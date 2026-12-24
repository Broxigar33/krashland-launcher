// Vidéos de la chaîne YouTube Krashland, sans clé d'API : le flux RSS public de la chaîne
// (15 dernières vidéos). L'identifiant de la chaîne (UC...) est lu une fois depuis la page
// du handle (@Krashland), puis gardé en mémoire.
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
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

// Dernière liste connue, gardée sur le disque : si YouTube répond une erreur (503, blocage temporaire),
// le launcher affiche cette liste au lieu d'un message d'erreur.
function diskFile() {
  try { return path.join(app.getPath('userData'), 'youtube-cache.json') } catch { return null }
}
function loadDisk() {
  try {
    const f = diskFile()
    if (!f || !fs.existsSync(f)) return
    const j = JSON.parse(fs.readFileSync(f, 'utf8'))
    if (Array.isArray(j.videos) && j.videos.length) cache = { at: 0, videos: j.videos }
    if (!channelId && /^UC[\w-]{22}$/.test(j.channelId || '')) channelId = j.channelId
  } catch {}
}
function saveDisk() {
  try {
    const f = diskFile()
    if (f) fs.writeFileSync(f, JSON.stringify({ channelId, videos: cache.videos, savedAt: Date.now() }), 'utf8')
  } catch {}
}
loadDisk()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Une requête YouTube avec un nouvel essai après quelques secondes (503 et erreurs réseau passagères)
async function getWithRetry(url, opts, tries = 2) {
  let last
  for (let i = 0; i < tries; i++) {
    try { return await axios.get(url, opts) } catch (e) {
      last = e
      const st = e.response?.status
      if (st && st < 500 && st !== 429) break
      if (i < tries - 1) await sleep(2500)
    }
  }
  throw last
}

async function resolveChannelId() {
  if (channelId) return channelId
  const { data } = await getWithRetry(config.YOUTUBE_URL, { headers: HEADERS, timeout: 15000, responseType: 'text' })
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

// Repli : la liste que le site krashland.fr garde déjà en cache (même flux, lu depuis le serveur du site)
async function fetchFromSite() {
  const { data } = await axios.get(`${config.API_BASE_URL}/site/videos`, { timeout: 10000 })
  const videos = (data?.videos || []).filter((v) => v?.id && v?.title)
  if (!videos.length) throw new Error('liste du site vide')
  return videos
}

export async function fetchYoutubeVideos(force = false) {
  if (!force && cache.videos.length && cache.at && Date.now() - cache.at < CACHE_MS) {
    return { ok: true, videos: cache.videos, channelUrl: config.YOUTUBE_URL }
  }
  let firstError = null
  // 1) Directement depuis YouTube (15 vidéos)
  try {
    const id = await resolveChannelId()
    const { data } = await getWithRetry(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, {
      headers: HEADERS, timeout: 15000, responseType: 'text'
    })
    const videos = parseFeed(data)
    if (!videos.length) throw new Error('flux vide')
    cache = { at: Date.now(), videos }
    saveDisk()
    return { ok: true, videos, channelUrl: config.YOUTUBE_URL }
  } catch (e) { firstError = e }
  // 2) Via le site (6 dernières vidéos), s'il répond
  try {
    const videos = await fetchFromSite()
    cache = { at: Date.now(), videos }
    saveDisk()
    return { ok: true, videos, channelUrl: config.YOUTUBE_URL, viaSite: true }
  } catch {}
  // 3) Dernière liste connue (mémoire ou disque)
  if (cache.videos.length) return { ok: true, videos: cache.videos, channelUrl: config.YOUTUBE_URL, stale: true }
  return { ok: false, error: firstError?.message || 'Erreur', channelUrl: config.YOUTUBE_URL }
}
