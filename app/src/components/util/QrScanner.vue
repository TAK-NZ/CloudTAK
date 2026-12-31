<template>
    <TablerModal size='lg'>
        <button
            type='button'
            class='btn-close'
            aria-label='Close'
            @click='emit("close")'
        />
        <div class='modal-header'>
            <div class='modal-title'>
                Scan a QR code
            </div>
        </div>
        <div class='modal-body'>
            <TablerAlert
                v-if='error'
                :err='error'
            />
            <video
                v-else
                ref='video'
                class='w-100 rounded bg-black'
                style='aspect-ratio: 1; object-fit: cover;'
                autoplay
                muted
                playsinline
            />
        </div>
    </TablerModal>
</template>

<script setup lang='ts'>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import jsQR from 'jsqr';
import { TablerAlert, TablerModal } from '@tak-ps/vue-tabler';

const emit = defineEmits<{
    scan: [value: string],
    close: []
}>();

const SCAN_INTERVAL_MS = 200;
/** Frames are read at this width at most, which is plenty for a QR code */
const SCAN_WIDTH = 800;

const video = ref<HTMLVideoElement | null>(null);
const error = ref<Error | undefined>();

let stream: MediaStream | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let closed = false;

function release(): void {
    closed = true;
    if (timer) clearTimeout(timer);
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = undefined;
}

const canvas = document.createElement('canvas');

function read(): void {
    const element = video.value;
    if (closed || !element) return;

    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context && element.videoWidth) {
        const scale = Math.min(1, SCAN_WIDTH / element.videoWidth);
        canvas.width = Math.round(element.videoWidth * scale);
        canvas.height = Math.round(element.videoHeight * scale);
        context.drawImage(element, 0, 0, canvas.width, canvas.height);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(image.data, image.width, image.height);
        if (code?.data) {
            release();
            emit('scan', code.data);
            return;
        }
    }

    timer = setTimeout(read, SCAN_INTERVAL_MS);
}

onMounted(async () => {
    try {
        const captured = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
        if (closed || !video.value) {
            for (const track of captured.getTracks()) track.stop();
            return;
        }
        stream = captured;
        video.value.srcObject = captured;
        read();
    } catch (err) {
        console.warn('Failed to open the camera', err);
        error.value = new Error('The camera could not be opened. Allow camera access in the phone\'s settings, or type the address.');
    }
});

onBeforeUnmount(release);
</script>
