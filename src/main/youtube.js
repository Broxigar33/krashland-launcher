// Vidéos de la chaîne YouTube Krashland, sans clé d'API : le flux RSS public de la chaîne
// (15 dernières vidéos). L'identifiant de la chaîne (UC...) est lu une fois depuis la page
// du handle (@Krashland), puis gardé en mémoire.
import axios from 'axios'
import config from './config.js'

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Accept-Language': 'fr-FR,fr;q=0.9',
  // Évite la page de consentement RGPD de YouTube
  Cookie: 'SOCS=CAI; CONSENT=YES+1'
}
const CACHE_MS = 10 * 60 * 1000

let channelId = config.YOUTUBE_CHANNEL_ID || null
let cache = { at: 0, videos: [] }

async function resolveChannelId() {
  if (channelId) return channelId
  const { data } = await axios.get(config.YOUTUBE_URL, { headers: HEADERS, timeout: 15000, responseType: 'text' })
  const m =
    /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(data) ||
    /"channelId":"(UC[\w-]{22})"/.exec(data) ||
    /"externalId":"(UC[\w-]{22})"/.exec(data) ||
    /channel_id=(UC[\w-]{22})/.exec(data)
  if (!m) throw new Error("identifiant de la chaîne introuvable")
  channelId = m[1]
  return channelId
}

function decode(s) {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
}

function parseFeed(xml) {
  const videos = []
  const re = /<entry>([\s\S]*?)<\/entry>/g
  let m
  while ((m = re.exec(xml))) {
    const e = m[1]
    const id = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(e)?.[1]
    const title = /<title>([\s\S]*?)<\/title>/.exec(e)?.[1]
    const published = /<published>([^<]+)<\/published>/.exec(e)?.[1]
    if (!id || !title) continue
    videos.push({
      id,
      title: decode(title.trim()),
      published: published || null,
      url: `https://www.youtube.com/watch?v=${id}`,
      thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
    })
  }
  return videos
}

export async function fetchYoutubeVideos(force = false) {
  if (!force && cache.videos.length && Date.now() - cache.at < CACHE_MS) {
    return { ok: true, videos: cache.videos, channelUrl: config.YOUTUBE_URL }
  }
  try {
    const id = await resolveChannelId()
    const { data } = await axios.get(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, {
      headers: HEADERS, timeout: 15000, responseType: 'text'
    })
    const videos = parseFeed(data)
    cache = { at: Date.now(), videos }
    return { ok: true, videos, channelUrl: config.YOUTUBE_URL }
  } catch (e) {
    // En cas d'échec réseau, on garde la dernière liste connue si elle existe
    if (cache.videos.length) return { ok: true, videos: cache.videos, channelUrl: config.YOUTUBE_URL, stale: true }
    return { ok: false, error: e.message || 'Erreur', channelUrl: config.YOUTUBE_URL }
  }
}
