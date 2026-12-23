/*
* How big a Quick Pic photo is (TAK-NZ/CloudTAK#355).
*
* With Data saver on, the camera is asked for a smaller picture so it sends faster on a slow link. The person can
* choose full size for one photo that matters; the choice is kept on this device, like the Data saver setting.
*/
export interface PhotoSettings {
    /** Largest width in pixels. The aspect ratio is kept */
    width: number;
    /** JPEG quality, 0 to 100 */
    quality: number;
}

/** What Quick Pic has always asked the camera for */
export const PHOTO_FULL: PhotoSettings = { width: 1600, quality: 80 };
/** Used while Data saver is on, unless the person chose full size */
export const PHOTO_SMALL: PhotoSettings = { width: 1024, quality: 60 };

/** Where this device keeps "send full size even with Data saver on" */
export const PHOTO_FULL_STORAGE_KEY = 'cloudtak-quick-pic-full-size';

export function readPreferFull(): boolean {
    try {
        return globalThis.localStorage?.getItem(PHOTO_FULL_STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
}

export function savePreferFull(on: boolean): void {
    try {
        globalThis.localStorage?.setItem(PHOTO_FULL_STORAGE_KEY, String(on));
    } catch (err) {
        console.warn('Could not save the photo size choice', err);
    }
}

export function photoSettings(lowData: boolean, preferFull: boolean): PhotoSettings {
    return lowData && !preferFull ? PHOTO_SMALL : PHOTO_FULL;
}

/**
 * Make a photo from the browser's file picker smaller. The camera plugin does this itself on a phone, but the
 * `<input capture>` of the web app returns whatever the camera made. A picture that is already small enough, or
 * one this cannot decode, is returned as it is, and so is a result that came out bigger than the original.
 */
export async function shrinkPhoto(file: File, to: PhotoSettings): Promise<File> {
    if (typeof createImageBitmap !== 'function') return file;
    try {
        const bitmap = await createImageBitmap(file);
        if (bitmap.width <= to.width) {
            bitmap.close?.();
            return file;
        }
        const width = to.width;
        const height = Math.max(1, Math.round(bitmap.height * (to.width / bitmap.width)));
        const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) : document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
        if (!context) {
            bitmap.close?.();
            return file;
        }
        context.drawImage(bitmap, 0, 0, width, height);
        bitmap.close?.();
        const quality = to.quality / 100;
        const blob: Blob | null = 'convertToBlob' in canvas
            ? await canvas.convertToBlob({ type: 'image/jpeg', quality })
            : await new Promise<Blob | null>((resolve) => (canvas as HTMLCanvasElement).toBlob(resolve, 'image/jpeg', quality));
        if (!blob || blob.size >= file.size) return file;
        return new File([blob], file.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' });
    } catch (err) {
        console.warn('Could not make the photo smaller, sending it as it is', err);
        return file;
    }
}
