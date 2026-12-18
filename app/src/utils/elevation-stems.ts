import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibreMap } from 'maplibre-gl';

/**
 * A thin vertical line from the ground up to every elevated symbol (see withElevation in
 * utils/styles.ts). Style layers cannot draw it: line layers are flat on the terrain and a
 * fill-extrusion height is relative to the terrain below it, while the symbols use an
 * absolute height. So this is a custom WebGL layer that reads the points the
 * `-elevated-ground` circle layers render, looks up the terrain height under each and draws
 * a screen-space ribbon between the two heights.
 */

export const STEM_LAYER_ID = 'cloudtak-elevation-stems';

/** Features beyond this are skipped; keeps indices within 16 bits and the refresh cheap */
const MAX_STEMS = 4000;
/** Minimum time between two refreshes while the map moves or data loads */
const REFRESH_MS = 250;
/** Stems shorter than this (metres) are not worth a line */
const MIN_STEM_METRES = 2;
/** Globe projection is only drawn for mercator; skip once the transition has started */
const MAX_PROJECTION_TRANSITION = 0.01;

const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6371008.8;

export interface Stem {
    id: string;
    lng: number;
    lat: number;
    /** Top of the stem, metres above sea level, already scaled by the terrain exaggeration */
    top: number;
}

export interface StemGeometry {
    /** Mercator x, y of the vertices' common origin; vertices are stored relative to it */
    origin: [number, number];
    /** x, y, z (mercator units, relative to origin for x and y) per vertex */
    positions: Float32Array;
    /** -1 or 1 per vertex: which side of the centre line the vertex is pushed to */
    sides: Float32Array;
    indices: Uint16Array;
    count: number;
}

/** Same projection as MercatorCoordinate.fromLngLat, without needing the maplibre runtime */
export function toMercator(lng: number, lat: number, altitude = 0): [number, number, number] {
    const x = (180 + lng) / 360;
    const y = (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;
    const z = altitude / (EARTH_CIRCUMFERENCE * Math.cos((lat * Math.PI) / 180));
    return [x, y, z];
}

/**
 * Every point rendered by the given circle layers, once per feature, in the order found.
 * A feature on a tile edge is returned once per tile by MapLibre, so the id is the key.
 */
export function collectStems(
    map: Pick<MapLibreMap, 'queryRenderedFeatures' | 'getLayer'>,
    layerIds: string[],
    exaggeration: number,
): Stem[] {
    const layers = layerIds.filter((id) => map.getLayer(id));
    if (!layers.length) return [];

    const found = new Map<string, Stem>();
    for (const feat of map.queryRenderedFeatures(undefined, { layers })) {
        if (feat.geometry.type !== 'Point') continue;
        const elevation = Number(feat.properties?.elevation);
        if (!Number.isFinite(elevation)) continue;

        const id = String(feat.properties?.id ?? feat.id ?? '');
        const key = id || `${feat.layer.id}:${feat.geometry.coordinates.join(',')}`;
        if (found.has(key)) continue;

        const [lng, lat] = feat.geometry.coordinates;
        found.set(key, { id: key, lng, lat, top: elevation * exaggeration });
        if (found.size >= MAX_STEMS) break;
    }
    return Array.from(found.values());
}

/**
 * Vertex data for the stems. `getGround` returns the terrain height at a position with the
 * exaggeration applied (Map.queryTerrainElevation), or null while the terrain tile is not loaded.
 */
export function buildStemGeometry(
    stems: Stem[],
    getGround: (lng: number, lat: number) => number | null,
): StemGeometry | null {
    const usable: Array<{ x: number; y: number; bottom: number; top: number; lat: number }> = [];
    for (const stem of stems) {
        const ground = getGround(stem.lng, stem.lat);
        if (ground === null || !Number.isFinite(ground)) continue;
        if (Math.abs(stem.top - ground) < MIN_STEM_METRES) continue;
        const [x, y] = toMercator(stem.lng, stem.lat);
        usable.push({ x, y, bottom: ground, top: stem.top, lat: stem.lat });
    }
    if (!usable.length) return null;

    // float32 cannot hold a world-sized mercator coordinate to better than a few metres,
    // so keep the vertices small by storing them relative to one of the stems
    const origin: [number, number] = [usable[0].x, usable[0].y];
    const positions = new Float32Array(usable.length * 4 * 3);
    const sides = new Float32Array(usable.length * 4);
    const indices = new Uint16Array(usable.length * 6);

    usable.forEach((stem, i) => {
        const unit = 1 / (EARTH_CIRCUMFERENCE * Math.cos((stem.lat * Math.PI) / 180));
        const dx = stem.x - origin[0];
        const dy = stem.y - origin[1];
        const ends = [stem.bottom * unit, stem.top * unit];
        for (let end = 0; end < 2; end++) {
            for (let side = 0; side < 2; side++) {
                const v = i * 4 + end * 2 + side;
                positions[v * 3] = dx;
                positions[v * 3 + 1] = dy;
                positions[v * 3 + 2] = ends[end];
                sides[v] = side === 0 ? -1 : 1;
            }
        }
        const v = i * 4;
        indices.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], i * 6);
    });

    return { origin, positions, sides, indices, count: usable.length };
}

/** `matrix` (column-major, applied to mercator coordinates) moved so it applies to coordinates relative to `origin` */
export function matrixRelativeTo(matrix: ArrayLike<number>, origin: [number, number]): Float32Array {
    const out = new Float32Array(16);
    for (let i = 0; i < 16; i++) out[i] = matrix[i];
    for (let row = 0; row < 4; row++) {
        out[12 + row] = matrix[12 + row] + matrix[row] * origin[0] + matrix[4 + row] * origin[1];
    }
    return out;
}

const VERTEX = `#version 300 es
uniform mat4 u_matrix;
uniform float u_half_width;
in vec3 a_pos;
in float a_side;
void main() {
    vec4 p = u_matrix * vec4(a_pos, 1.0);
    p.x += a_side * u_half_width * p.w;
    gl_Position = p;
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 fragColor;
void main() {
    fragColor = u_color;
}`;

/** Two passes so the white core stays readable on light and dark basemaps: [width in CSS px, premultiplied rgba] */
const PASSES: Array<[number, [number, number, number, number]]> = [
    [3.5, [0, 0, 0, 0.6]],
    [1.5, [0.9, 0.9, 0.9, 0.9]],
];

export class ElevationStemLayer implements CustomLayerInterface {
    id = STEM_LAYER_ID;
    type = 'custom' as const;
    renderingMode = '3d' as const;

    private map?: MapLibreMap;
    private program: WebGLProgram | null = null;
    private vao: WebGLVertexArrayObject | null = null;
    private buffers: WebGLBuffer[] = [];
    private geometry: StemGeometry | null = null;
    private uploaded: StemGeometry | null = null;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private readonly listener = () => this.schedule();

    constructor(private readonly getLayerIds: () => string[]) {}

    onAdd(map: MapLibreMap): void {
        this.map = map;
        for (const event of ['move', 'sourcedata', 'terrain', 'idle'] as const) map.on(event, this.listener);
        this.schedule();
    }

    onRemove(map: MapLibreMap, gl: WebGL2RenderingContext): void {
        for (const event of ['move', 'sourcedata', 'terrain', 'idle'] as const) map.off(event, this.listener);
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        this.release(gl);
        this.map = undefined;
    }

    /** Rebuild the stems now, from what the map currently renders */
    refresh(): void {
        const map = this.map;
        if (!map) return;

        const terrain = map.getTerrain();
        if (!terrain) {
            if (this.geometry) {
                this.geometry = null;
                map.triggerRepaint();
            }
            return;
        }

        const stems = collectStems(map, this.getLayerIds(), terrain.exaggeration ?? 1);
        const next = buildStemGeometry(stems, (lng, lat) => map.queryTerrainElevation([lng, lat]));
        if (next || this.geometry) {
            this.geometry = next;
            map.triggerRepaint();
        }
    }

    private schedule(): void {
        if (this.timer || !this.map) return;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.refresh();
        }, REFRESH_MS);
    }

    private release(gl: WebGL2RenderingContext): void {
        for (const buffer of this.buffers) gl.deleteBuffer(buffer);
        this.buffers = [];
        if (this.vao) gl.deleteVertexArray(this.vao);
        this.vao = null;
        if (this.program) gl.deleteProgram(this.program);
        this.program = null;
        this.uploaded = null;
    }

    private compile(gl: WebGL2RenderingContext): WebGLProgram | null {
        const build = (type: number, source: string) => {
            const shader = gl.createShader(type);
            if (!shader) return null;
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            return shader;
        };
        const vertex = build(gl.VERTEX_SHADER, VERTEX);
        const fragment = build(gl.FRAGMENT_SHADER, FRAGMENT);
        const program = gl.createProgram();
        if (!vertex || !fragment || !program) return null;

        gl.attachShader(program, vertex);
        gl.attachShader(program, fragment);
        gl.linkProgram(program);
        gl.deleteShader(vertex);
        gl.deleteShader(fragment);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            console.error('Elevation stems: shader link failed', gl.getProgramInfoLog(program));
            gl.deleteProgram(program);
            return null;
        }
        return program;
    }

    private upload(gl: WebGL2RenderingContext, program: WebGLProgram, geometry: StemGeometry): void {
        if (!this.vao) {
            this.vao = gl.createVertexArray();
            this.buffers = [gl.createBuffer(), gl.createBuffer(), gl.createBuffer()];
        }
        gl.bindVertexArray(this.vao);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[0]);
        gl.bufferData(gl.ARRAY_BUFFER, geometry.positions, gl.DYNAMIC_DRAW);
        const pos = gl.getAttribLocation(program, 'a_pos');
        gl.enableVertexAttribArray(pos);
        gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[1]);
        gl.bufferData(gl.ARRAY_BUFFER, geometry.sides, gl.DYNAMIC_DRAW);
        const side = gl.getAttribLocation(program, 'a_side');
        gl.enableVertexAttribArray(side);
        gl.vertexAttribPointer(side, 1, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers[2]);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.indices, gl.DYNAMIC_DRAW);
        this.uploaded = geometry;
    }

    render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput): void {
        const geometry = this.geometry;
        if (!geometry || !this.map) return;

        const projection = options.defaultProjectionData;
        // Only the mercator matrix is used, which is what the map draws once it is zoomed in;
        // at the globe scale the stems would be sub-pixel anyway
        if (projection.projectionTransition > MAX_PROJECTION_TRANSITION) return;

        if (!this.program) this.program = this.compile(gl);
        if (!this.program) return;

        gl.useProgram(this.program);
        if (this.uploaded !== geometry || !this.vao) this.upload(gl, this.program, geometry);
        else gl.bindVertexArray(this.vao);

        const matrix = matrixRelativeTo(projection.fallbackMatrix, geometry.origin);
        gl.uniformMatrix4fv(gl.getUniformLocation(this.program, 'u_matrix'), false, matrix);

        const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
        const color = gl.getUniformLocation(this.program, 'u_color');
        const halfWidth = gl.getUniformLocation(this.program, 'u_half_width');
        for (const [width, rgba] of PASSES) {
            gl.uniform1f(halfWidth, (width * dpr) / gl.drawingBufferWidth);
            gl.uniform4fv(color, rgba);
            gl.drawElements(gl.TRIANGLES, geometry.count * 6, gl.UNSIGNED_SHORT, 0);
        }

        gl.bindVertexArray(null);
    }
}
