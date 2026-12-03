import type { AnchorHTMLAttributes, FunctionalComponent, PropType } from 'vue'
import { h, mergeProps } from 'vue'
import CardBrand from './CardBrand.vue'

interface CardFrameProps {
  tag?: 'a' | 'div' | 'span'
  captionTag?: 'div' | 'span'
  groupClass?: string
  href?: string
  bodyLink?: AnchorHTMLAttributes
  bottomBorder?: boolean
  brandTheme?: 'primary' | 'private' | 'redacted'
  brand?: {
    title: string
    color?: { light: string, dark: string, ink: string }
  }
}

const CardFrame: FunctionalComponent<CardFrameProps> = ({ tag = 'span', captionTag = tag === 'div' ? 'div' : 'span', groupClass, href, bodyLink, bottomBorder, brandTheme, brand }, { attrs, slots }) => {
  const linked = tag === 'a' && !! href
  const color = brand?.color
  const header = brand
    ? [h(CardBrand, {
        title: brand.title,
        out: linked || !! bodyLink?.href,
      }, { icon: slots.brandIcon })]
    : slots.header?.() ?? []
  const body = [... header, ... (slots.default?.() ?? [])]
  const children = bodyLink ? [h('a', bodyLink, body)] : body
  if (slots.caption)
    children.push(h(captionTag, { class: 'carousel-caption' }, slots.caption()))

  const root = mergeProps(attrs, {
    ... (linked ? { href } : {}),
    'data-card-frame': bottomBorder ? 'bordered' : '',
    'data-card-brand-theme': brandTheme,
    'style': color && {
      '--card-brand-light': color.light,
      '--card-brand-dark': color.dark,
      '--card-brand-ink': color.ink,
    },
  })
  return h(tag, root, groupClass ? [h(tag === 'div' ? 'div' : 'span', { class: groupClass }, children)] : children)
}

CardFrame.props = {
  tag: String as PropType<CardFrameProps['tag']>,
  captionTag: String as PropType<CardFrameProps['captionTag']>,
  groupClass: String,
  href: String,
  bodyLink: Object as PropType<AnchorHTMLAttributes>,
  bottomBorder: Boolean,
  brandTheme: String as PropType<CardFrameProps['brandTheme']>,
  brand: Object as PropType<CardFrameProps['brand']>,
}
CardFrame.inheritAttrs = false
CardFrame.displayName = 'MyContentHtmlCardFrame'

export default CardFrame
