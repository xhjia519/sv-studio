'use strict';

/**
 * 评论 / 弹幕统一入口。
 * 按链接特征分派：抖音走隐藏窗口借 Cookie，B 站走 Node 直连（详见 biliComments）。
 * 两边都归一成同一份结构，前端只按 platform 决定要不要显示弹幕区。
 */

const downloader = require('./downloader');
const douyin = require('./douyinComments');
const bili = require('./biliComments');

const PLATFORMS = {
  douyin: { name: '抖音', danmaku: false },
  bilibili: { name: 'B站', danmaku: true }
};

function detect(text) {
  const url = downloader.extractUrl(text) || String(text || '').trim();
  if (/bilibili\.com|b23\.tv|BV[0-9A-Za-z]{10}/i.test(url) || /(?:^|[^0-9a-zA-Z])av\d{1,12}/i.test(url)) {
    return { platform: 'bilibili', url };
  }
  if (/douyin\.com|iesdouyin\.com|v\.douyin/i.test(url)) {
    return { platform: 'douyin', url };
  }
  return { platform: null, url };
}

async function fetchComments(payload = {}) {
  const { platform, url } = detect(payload.text);
  if (!platform) throw new Error('没认出链接平台，目前支持抖音与 B 站');

  if (platform === 'bilibili') {
    const r = await bili.fetchAll({ ...payload, text: url });
    return {
      platform,
      platformName: PLATFORMS.bilibili.name,
      title: r.video.title,
      cover: r.video.cover,
      author: r.video.owner,
      link: `https://www.bilibili.com/video/${r.video.bvid}`,
      commentTotal: r.commentTotal,
      scanned: r.scanned,
      pages: r.pages,
      limited: r.limited,
      comments: r.comments,
      commentError: r.commentError,
      danmakuTotal: r.danmakuTotal,
      danmaku: r.danmaku,
      danmakuError: r.danmakuError,
      ms: r.ms
    };
  }

  const r = await douyin.topComments({ ...payload, text: url });
  return {
    platform,
    platformName: PLATFORMS.douyin.name,
    title: '',
    cover: '',
    author: '',
    link: '',
    commentTotal: r.total,
    scanned: r.scanned,
    pages: r.pages,
    comments: r.comments,
    commentError: '',
    danmakuTotal: 0,
    danmaku: [],
    danmakuError: '',
    ms: r.ms
  };
}

module.exports = { fetchComments, detect, PLATFORMS };
