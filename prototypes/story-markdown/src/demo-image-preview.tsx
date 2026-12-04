import type { PropType } from 'vue'
import { defineComponent, h, onMounted, ref } from 'vue'

export interface DemoPreviewImage {
  url: string
  alt: string
}

export const DemoImagePreview = defineComponent({
  props: {
    images: { type: Array as PropType<readonly DemoPreviewImage[]>, required: true },
    initialIndex: { type: Number, required: true },
  },
  emits: ['close'],
  setup(props, { emit }) {
    const dialog = ref<HTMLDialogElement>()
    const index = ref(props.initialIndex)

    function step(delta: number) {
      index.value = (index.value + delta + props.images.length) % props.images.length
    }

    onMounted(() => dialog.value?.showModal())

    return () => {
      const image = props.images[index.value]!
      return (
        <dialog
          ref={dialog}
          class="image-preview"
          aria-label="图片预览"
          onCancel={(event) => {
            event.preventDefault()
            emit('close')
          }}
          onClick={(event) => {
            if (event.target === dialog.value)
              emit('close')
          }}
          onKeydown={(event) => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault()
              step(event.key === 'ArrowLeft' ? - 1 : 1)
            }
          }}
        >
          <div class="image-preview-content">
            <div class="image-preview-toolbar">
              {h('span', { role: 'status' }, `${index.value + 1} / ${props.images.length}`)}
              <button type="button" autofocus onClick={() => emit('close')}>关闭</button>
            </div>
            <img src={image.url} alt={image.alt} />
            {props.images.length > 1 && (
              <div class="image-preview-controls">
                <button type="button" onClick={() => step(- 1)}>上一张</button>
                <button type="button" onClick={() => step(1)}>下一张</button>
              </div>
            )}
          </div>
        </dialog>
      )
    }
  },
})
