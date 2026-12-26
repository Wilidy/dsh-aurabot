import crypto from 'node:crypto'

export function generateDynamicHash(dynamic) {
  const author = dynamic.modules.module_author
  const content = dynamic.modules.module_dynamic

  const keyInfo = {
    id: dynamic.id_str,
    authorUid: author.mid,
    authorName: author.name,
    type: dynamic.type,
    timestamp: author.pub_ts,
    text: content.desc?.text || '',
    majorType: content.major?.type || '',
  }
  return crypto.createHash('md5').update(JSON.stringify(keyInfo)).digest('hex')
}

export function parseDynamicContent(dynamicContent) {
  const content: Record<string, unknown> = {
    text: dynamicContent.desc?.text || '',
    type: dynamicContent.major?.type || 'unknown',
  }
  if (dynamicContent.major) {
    const major = dynamicContent.major
    switch (major.type) {
      case 'MAJOR_TYPE_ARCHIVE':
        if (major.archive) {
          content.video = {
            aid: major.archive.aid,
            bvid: major.archive.bvid,
            title: major.archive.title,
            desc: major.archive.desc,
            cover: major.archive.cover,
            url: major.archive.jump_url,
          }
        }
        break
      case 'MAJOR_TYPE_DRAW':
        if (major.draw) {
          content.images = major.draw.items.map((item) => item.src)
        }
        break
      case 'MAJOR_TYPE_ARTICLE':
        if (major.article) {
          content.article = {
            id: major.article.id,
            title: major.article.title,
            desc: major.article.desc,
            covers: major.article.covers,
            url: major.article.jump_url,
          }
        }
        break
      case 'MAJOR_TYPE_LIVE':
        if (major.live) {
          content.live = {
            id: major.live.id,
            title: major.live.title,
            cover: major.live.cover,
            url: major.live.jump_url,
            isLive: major.live.live_state === 1,
          }
        }
        break
    }
  }
  return content
}

export function getDynamicEventName(dynamicType) {
  const typeMap = {
    DYNAMIC_TYPE_AV: 'bilibili/dynamic-video-update',
    DYNAMIC_TYPE_DRAW: 'bilibili/dynamic-image-update',
    DYNAMIC_TYPE_WORD: 'bilibili/dynamic-text-update',
    DYNAMIC_TYPE_ARTICLE: 'bilibili/dynamic-article-update',
    DYNAMIC_TYPE_LIVE_RCMD: 'bilibili/dynamic-live-update',
    DYNAMIC_TYPE_FORWARD: 'bilibili/dynamic-forward-update',
    DYNAMIC_TYPE_PGC: 'bilibili/dynamic-pgc-update',
    DYNAMIC_TYPE_UGC_SEASON: 'bilibili/dynamic-ugc-season-update',
  }
  return typeMap[dynamicType] || 'bilibili/dynamic-unknown-update'
}
