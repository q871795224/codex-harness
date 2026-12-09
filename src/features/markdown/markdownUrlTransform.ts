import { defaultUrlTransform, type UrlTransform } from 'react-markdown'
import { isOpenableExternalUrl } from './MarkdownLink'
import { isSessionLink } from '../../core/conversations/links'

export const markdownUrlTransform: UrlTransform = (url, key, node) => {
  if (key === 'href' && node.tagName === 'a' && (isSessionLink(url) || isOpenableExternalUrl(url))) return url
  return defaultUrlTransform(url)
}
