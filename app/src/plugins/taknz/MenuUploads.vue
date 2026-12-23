<template>
    <MenuTemplate name='Uploads'>
        <div class='col-12 d-flex flex-column gap-2 py-2'>
            <TablerNone
                v-if='!uploads.length'
                label='Nothing is waiting to be sent'
                :create='false'
            />
            <StandardItem
                v-for='upload in uploads'
                :key='upload.id'
                :hover='false'
                data-testid='upload-item'
            >
                <div class='d-flex gap-3 px-3 py-3'>
                    <div
                        class='d-flex align-items-center justify-content-center rounded bg-black bg-opacity-25 flex-shrink-0'
                        style='width: 38px; height: 38px;'
                    >
                        <IconCamera
                            v-if='upload.kind === "attachment" && upload.mime.startsWith("image/")'
                            :size='20'
                            stroke='1.5'
                        />
                        <IconFile
                            v-else
                            :size='20'
                            stroke='1.5'
                        />
                    </div>
                    <div class='flex-grow-1 min-width-0'>
                        <div class='fw-semibold text-white text-truncate'>
                            {{ upload.name }}
                        </div>
                        <UploadStatusRow :upload='upload' />
                    </div>
                </div>
            </StandardItem>
            <div
                v-if='uploads.length'
                class='small text-secondary px-1'
            >
                Sent items disappear after a day. Uploads that are waiting also send when you open the app again.
            </div>
        </div>
    </MenuTemplate>
</template>
<script setup lang='ts'>
import { IconCamera, IconFile } from '@tabler/icons-vue';
import { TablerNone } from '@tak-ps/vue-tabler';
import MenuTemplate from '../../components/CloudTAK/util/MenuTemplate.vue';
import StandardItem from '../../components/CloudTAK/util/StandardItem.vue';
import UploadStatusRow from '../../components/CloudTAK/UploadStatusRow.vue';
import { useUploads } from '../../utils/use-uploads.ts';

const uploads = useUploads();
</script>
