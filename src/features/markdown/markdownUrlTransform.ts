import { defaultUrlTransform, type UrlTransform } from 'react-markdown'
import { isOpenableExternalUrl, parseLocalFileReference } from './MarkdownLink'
import { isSessionLink } from '../../core/conversations/links'

export const markdownUrlTransform: UrlTransform = (url, key, node) => {
  // Preserve file:// references for MarkdownLink's native file handler.
  if (key === 'href' && node.tagName === 'a'
    && (isSessionLink(url) || isOpenableExternalUrl(url) || parseLocalFileReference(url))) return url
  return defaultUrlTransform(url)
}
