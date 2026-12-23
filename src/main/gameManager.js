import fs from 'fs'
import path from 'path'
import os from 'os'
import crypto from 'crypto'
import https from 'https'
import http from 'http'
import { exec as execCb, spawn } from 'child_process'
import axios from 'axios'
import config from './config.js'

const { MANIFEST_URL, MANIFEST_FALLBACK_URL, REALMLIST, REALMLIST_LOCALE, CONFIRM_THRESHOLD_BYTES, MANIFEST_PUBLIC_KEY, DOWNLOAD_CONNECTIONS, SEGMENT_MIN_BYTES } = config

/**
 * Gère la vérification et le téléchargement des fichiers du client WoW.
 * Le manifest distant liste tous les fichiers attendus (chemin, taille, sha256).
 * On compare à l'état local et on télécharge uniquement ce qui manque ou diffère.
 */

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (d) => hash.update(d))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

// Fichiers qui ne doivent JAMAIS être synchronisés depuis le manifest, même si
// le générateur les a laissés passer :
//  - manifest.json : auto-référence, son hash est forcément périmé au moment où
//    le manifest est écrit → mismatch sha256 systématique → sync en échec.
//  - l'exe du launcher : verrouillé par Windows s'il tourne depuis le dossier
//    d'install → EPERM à la copie.
const NEVER_SYNCED = new Set(['manifest.json', 'krashlauncher.exe', 'krashland-launcher.exe'])

function isNeverSynced(relPath) {
  return NEVER_SYNCED.has(relPath.toLowerCase())
}

function getUrlForFile(manifestBaseUrl, relPath) {
  // Le manifest et les fichiers du client sont servis depuis le même dossier CDN
  const base = manifestBaseUrl.slice(0, manifestBaseUrl.lastIndexOf('/') + 1)
  return base + relPath.split('/').map(encodeURIComponent).join('/')
}

function sanitizeManifest(manifest) {
  if (!manifest || !Array.isArray(manifest.files)) return manifest
  const files = manifest.files.filter((f) => {
    if (!isNeverSynced(f.path)) return true
    console.warn(`[sync] entrée ignorée (non synchronisable) : ${f.path}`)
    return false
  })
  if (files.length === manifest.files.length) return manifest
  return { ...manifest, files, fileCount: files.length }
}

// ── Signature du manifest ───────────────────────────────────────────────────
// Le manifest liste tous les fichiers du jeu avec leur sha256 : qui contrôle le manifest contrôle ce que
// reçoivent les joueurs. Il est donc signé (Ed25519) à la génération (tools/generate-manifest.js) : le fichier
// manifest.json.sig est vérifié ici avec la clé publique embarquée dans le launcher.
//  - signature présente et valide  -> accepté, et le launcher exigera désormais toujours une signature ;
//  - signature présente mais fausse -> refusé (fichier altéré ou clé différente) ;
//  - signature absente             -> accepté tant que ce poste n'a jamais vu de manifest signé (période de
//    transition), refusé ensuite : un pirate ne peut pas simplement retirer le fichier .sig.
let sigRequired = false
let lastManifestSigned = false

export function setSignatureRequired(v) { sigRequired = !!v }
export function wasLastManifestSigned() { return lastManifestSigned }

async function fetchManifestFrom(url) {
  const { data } = await axios.get(url, { timeout: 15000, responseType: 'arraybuffer' })
  const raw = Buffer.from(data)

  let sig = null
  try {
    const r = await axios.get(url + '.sig', { timeout: 10000, responseType: 'text', transformResponse: [(d) => d] })
    const txt = String(r.data || '').trim()
    // Une signature Ed25519 fait 64 octets (88 caractères en base64). Autre chose (page d'erreur HTML d'un
    // serveur qui répond 200 à tout…) = pas de signature.
    if (/^[A-Za-z0-9+/]{86}==$/.test(txt)) sig = txt
  } catch (err) {
    if (err.response?.status !== 404 && sigRequired) {
      throw new Error(`Impossible de vérifier la signature du manifest (${err.message})`)
    }
  }

  if (sig) {
    let ok = false
    try { ok = crypto.verify(null, raw, MANIFEST_PUBLIC_KEY, Buffer.from(sig, 'base64')) } catch {}
    if (!ok) throw new Error('Signature du manifest invalide : mise à jour refusée par sécurité. Réessaie plus tard ou préviens un administrateur.')
    lastManifestSigned = true
  } else {
    lastManifestSigned = false
    if (sigRequired) throw new Error('Le manifest du serveur n\'est pas signé : mise à jour refusée par sécurité. Préviens un administrateur.')
    console.warn('[sync] manifest non signé (accepté : période de transition)')
  }

  return sanitizeManifest(JSON.parse(raw.toString('utf8')))
}

export async function fetchManifest() {
  try {
    return await fetchManifestFrom(MANIFEST_URL)
  } catch (err) {
    // Une signature invalide ou manquante n'est jamais « contournée » par le serveur de secours
    if (!MANIFEST_FALLBACK_URL || /signature|signé/i.test(err.message)) throw err
    console.warn(`[sync] manifest primaire KO (${err.message}) — tentative sur le serveur de secours`)
    return await fetchManifestFrom(MANIFEST_FALLBACK_URL)
  }
}

/**
 * Check léger : récupère uniquement la version du manifest distant, sans rien
 * comparer ni télécharger. Utilisé au démarrage pour savoir si un sync est
 * nécessaire, sans payer le coût d'un diff complet à chaque ouverture.
 */
/**
 * Contrôle rapide (aucune lecture de contenu) : le manifest distant est-il à la
 * même version que la dernière synchro ET tous ses fichiers existent-ils avec la
 * bonne taille ? Évite d'afficher « prêt à jouer » quand un patch a été supprimé.
 */
export async function quickCheck(installPath, localVersion) {
  const manifest = await fetchManifest()
  if (localVersion !== manifest.version) {
    return { upToDate: false, remoteVersion: manifest.version, reason: 'version' }
  }
  for (const f of manifest.files) {
    try {
      if (fs.statSync(path.join(installPath, f.path)).size !== f.size) {
        return { upToDate: false, remoteVersion: manifest.version, reason: 'taille', file: f.path }
      }
    } catch {
      return { upToDate: false, remoteVersion: manifest.version, reason: 'absent', file: f.path }
    }
  }
  return { upToDate: true, remoteVersion: manifest.version }
}

export async function fetchManifestVersion() {
  const manifest = await fetchManifest()
  return manifest.version
}

// Nombre de fichiers vérifiés (hash) en parallèle. Limité pour ne pas saturer
// un disque mécanique (HDD) — sur un SSD ça pourrait monter plus haut, mais on
// reste prudent pour les configs modestes visées par le serveur.
const DIFF_CONCURRENCY = 5

// Fichiers dont le manifest ne donne pas d'empreinte (contrôlés sur la taille seulement) : remis à zéro à chaque diffManifest
let unverifiedFiles = []

async function checkSingleFile(installPath, file, strict = false) {
  const localPath = path.join(installPath, file.path)

  if (!fs.existsSync(localPath)) {
    console.log(`[sync] ABSENT  : ${file.path}`)
    return true
  }

  const stat = fs.statSync(localPath)
  if (stat.size !== file.size) {
    console.log(`[sync] TAILLE  : ${file.path} (local=${stat.size} manifest=${file.size})`)
    return true
  }

  // Le manifest ne fournit pas d'empreinte (sha256 vide : cas des très gros patchs) : le contenu ne peut pas être
  // comparé, seule la taille (déjà bonne ici) est contrôlable. Sans ce cas, un hash comparé à « vide » donnait
  // toujours « fichier abîmé » et proposait de retélécharger des dizaines de Go inutilement.
  if (!file.sha256) {
    unverifiedFiles.push(file.path)
    return false
  }

  const localMtime = Math.floor(stat.mtimeMs / 1000)
  if (!strict && file.mtime && localMtime === file.mtime) {
    // Taille + date identiques : on fait confiance sans relire le fichier
    return false
  }

  // mtime différent ou absent dans le manifest → vérification sha256
  try {
    const localHash = await sha256File(localPath)
    if (localHash !== file.sha256) {
      console.log(`[sync] SHA256  : ${file.path} (mtime local=${localMtime} manifest=${file.mtime})`)
      return true
    }
    // Contenu identique au manifest : on aligne la date du fichier sur celle du
    // manifest, pour que les prochains lancements prennent le fast-path
    // taille+mtime au lieu de re-hasher plusieurs dizaines de Go à chaque fois.
    if (file.mtime) {
      try { fs.utimesSync(localPath, file.mtime, file.mtime) } catch {}
    }
    return false
  } catch {
    console.log(`[sync] ERREUR  : impossible de lire ${file.path}`)
    return true
  }
}

/**
 * Compare le manifest distant à l'installation locale.
 * Retourne la liste des fichiers à télécharger (absents ou hash différent)
 * et la taille totale à télécharger.
 *
 * Optimisation 1 : si taille ET date de modification (mtime) du fichier local
 * correspondent à celles du manifest, on considère le fichier intact sans le
 * relire entièrement (évite de re-hasher tous les fichiers à chaque lancement,
 * ce qui peut prendre plusieurs minutes sur un gros client). Le sha256 n'est
 * calculé que si mtime/taille diffèrent, ou si le manifest ne fournit pas de
 * mtime (rétrocompatibilité avec un ancien manifest).
 *
 * Optimisation 2 : les fichiers sont vérifiés par lots de DIFF_CONCURRENCY en
 * parallèle plutôt qu'un par un. Avant, un client avec beaucoup de fichiers
 * ratant le fast-path (ex: mtimes non préservés après une copie/transfert)
 * additionnait le temps de lecture de CHAQUE fichier en série — avec des MPQ
 * de plusieurs centaines de Mo, ça pouvait largement dépasser la minute. En
 * parallèle, le temps total se rapproche du fichier le plus lent du lot plutôt
 * que de leur somme.
 */
export async function diffManifest(installPath, manifest, onProgress, strict = false, concurrencyOverride = 0) {
  const toDownload = []
  unverifiedFiles = []
  let checked = 0
  let checkedBytes = 0
  const allBytes = manifest.files.reduce((a, f) => a + f.size, 0)
  const startTime = Date.now()
  // Vérification stricte : chaque fichier est relu en entier (sha256), sans se fier aux dates.
  // Moins de fichiers à la fois pour ne pas faire s'étrangler un disque dur mécanique.
  const concurrency = concurrencyOverride || (strict ? 3 : DIFF_CONCURRENCY)

  for (let i = 0; i < manifest.files.length; i += concurrency) {
    const batch = manifest.files.slice(i, i + concurrency)
    const results = await Promise.all(
      batch.map((file) => checkSingleFile(installPath, file, strict))
    )
    checkedBytes += batch.reduce((a, f) => a + f.size, 0)

    results.forEach((needsDownload, idx) => {
      if (needsDownload) toDownload.push(batch[idx])
    })

    checked += batch.length
    const elapsedSec = (Date.now() - startTime) / 1000
    // Estimation sur les octets (les fichiers vont de quelques Ko à 4 Go) et non sur leur nombre
    const rate = elapsedSec > 0.5 ? checkedBytes / elapsedSec : 0
    const etaSeconds = rate > 0 ? Math.round((allBytes - checkedBytes) / rate) : null
    if (onProgress) onProgress({ phase: 'checking', checked, total: manifest.files.length, etaSeconds })
  }

  return {
    toDownload,
    totalBytes: toDownload.reduce((sum, f) => sum + f.size, 0),
    unverified: unverifiedFiles.slice()
  }
}

/**
 * Copie src → dest de façon robuste.
 *
 * - Chemin cloud (OneDrive, Dropbox…) : tue le client sync juste avant l'écriture
 *   (il peut s'être relancé depuis le kill initial en début de sync), attend que les
 *   handles soient libérés, puis essaie copyFile + fallback createWriteStream.
 * - Chemin local normal : unlink + copyFile direct, sans overhead taskkill.
 *   En cas d'EPERM (Defender scan court), retry avec backoff.
 *
 * La détection du chemin cloud est faite sur `dest` lui-même pour éviter de passer
 * le flag à travers toute la chaîne downloadFile → downloadFileOnce → safeCopyFile.
 */
async function safeCopyFile(src, dest) {
  const inCloud = isCloudSyncedPath(dest)
  const MAX = 3

  for (let attempt = 1; attempt <= MAX; attempt++) {
    if (inCloud) {
      // OneDrive peut s'être relancé pendant le téléchargement du fichier — on le
      // tue à nouveau juste avant l'écriture pour être sûr que ses handles sont libres.
      await new Promise(r => execCb('taskkill /f /im OneDrive.exe 2>nul', () => r()))
      await new Promise(r => setTimeout(r, 400))
    }

    // Supprimer l'ancienne version pour libérer un lock de lecture résiduel
    try { await fs.promises.unlink(dest) } catch {}

    try {
      await fs.promises.copyFile(src, dest)
      return
    } catch (err) {
      const retryable = err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY'
      if (!retryable) throw err

      if (inCloud) {
        // Fallback stream : libuv ouvre avec FILE_SHARE_READ|WRITE|DELETE (plus permissif
        // que CopyFileEx qui n'autorise que FILE_SHARE_READ sur la destination).
        try {
          await new Promise((res, rej) => {
            const rs = fs.createReadStream(src)
            const ws = fs.createWriteStream(dest, { flags: 'w' })
            rs.on('error', rej)
            ws.on('error', rej)
            ws.on('finish', res)
            rs.pipe(ws)
          })
          return
        } catch (streamErr) {
          if (attempt === MAX) throw streamErr
        }
      } else if (attempt === MAX) {
        throw err
      }

      await new Promise(r => setTimeout(r, 500 * attempt))
    }
  }
}

// Délai sans données avant d'aborter la connexion. 60s pour les gros fichiers MPQ
// sur des connexions lentes — 30s était trop agressif et causait des faux timeouts
// qui faisaient chuter la progression à 0% par soustraction des bytes du retry.
const STALL_TIMEOUT_MS = 60000

/**
 * Emplacement du fichier temporaire d'un téléchargement. Le nom est dérivé du
 * sha256 attendu (ou de l'URL), donc stable d'une tentative à l'autre et d'un
 * lancement du launcher à l'autre : c'est ce qui permet la reprise. Un fichier
 * dont le contenu change côté serveur obtient un nom différent, donc aucun
 * risque de reprendre sur un .part périmé.
 *
 * Le tmp vit dans os.tmpdir() et non à côté de la destination : OneDrive (ou un
 * autre client de sync cloud) verrouillait le .part pendant le téléchargement,
 * ce qui provoquait un EPERM au moment de le déplacer.
 */
function tmpPathFor(url, expectedHash) {
  const key = expectedHash || crypto.createHash('sha256').update(url).digest('hex')
  return path.join(os.tmpdir(), `krash-${key.slice(0, 32)}.part`)
}

function sizeOf(p) {
  try {
    return fs.statSync(p).size
  } catch {
    return 0
  }
}

/**
 * Télécharge une fois, en reprenant le .part existant s'il y en a un.
 *
 * onBytes(total) reçoit le nombre d'octets présents sur le disque pour CE fichier
 * (reprise comprise), pas un delta : la progression reste juste même quand une
 * tentative échoue et repart, sans avoir à soustraire quoi que ce soit.
 */
function downloadFileSingle(url, destPath, onBytes, onFinalize, expectedHash, expectedSize) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true })

    const tmpPath = tmpPathFor(url, expectedHash)
    let startByte = sizeOf(tmpPath)

    // Un .part plus gros que le fichier attendu ne peut venir que d'un reste
    // incohérent : on repart de zéro plutôt que de tenter un Range invalide.
    if (expectedSize && startByte >= expectedSize) {
      try { fs.unlinkSync(tmpPath) } catch {}
      startByte = 0
    }

    let received = startByte
    let fileStream = null
    const client = url.startsWith('https') ? https : http

    let done = false
    let stallTimer = null

    // failed() garde le .part sur le disque : c'est lui qui sera repris à la
    // tentative suivante. Seules les erreurs d'intégrité le suppriment.
    function failed(err) {
      if (done) return
      done = true
      if (stallTimer) clearTimeout(stallTimer)
      fileStream?.destroy()
      reject(err)
    }

    function discardAndFail(err) {
      if (done) return
      done = true
      if (stallTimer) clearTimeout(stallTimer)
      fileStream?.destroy()
      fs.unlink(tmpPath, () => {})
      reject(err)
    }

    function resetStall() {
      if (stallTimer) clearTimeout(stallTimer)
      stallTimer = setTimeout(() => {
        req.destroy(new Error(`Timeout : aucune donnée reçue depuis ${STALL_TIMEOUT_MS / 1000}s`))
      }, STALL_TIMEOUT_MS)
    }

    const headers = startByte > 0 ? { Range: `bytes=${startByte}-` } : {}
    const req = client.get(url, { headers }, (res) => {
      // 206 : le serveur honore la reprise, on complète le .part existant.
      // 200 avec une requête Range : il l'ignore et renvoie tout depuis le début,
      // on repart donc de zéro en écrasant le .part.
      const resuming = res.statusCode === 206
      const restarting = res.statusCode === 200

      if (!resuming && !restarting) {
        res.resume() // vide le corps, sinon le socket reste ouvert
        // 416 : le serveur juge la plage invalide (fichier raccourci côté serveur).
        // On jette le .part pour que la tentative suivante reparte proprement.
        if (res.statusCode === 416) {
          return discardAndFail(new Error(`Plage invalide pour ${path.basename(destPath)}, reprise abandonnée`))
        }
        return failed(new Error(`HTTP ${res.statusCode} pour ${url}`))
      }

      if (restarting && startByte > 0) {
        console.log(`[sync] reprise refusée par le serveur : ${path.basename(destPath)}, redémarrage depuis 0`)
        startByte = 0
        received = 0
      }

      if (resuming) {
        console.log(`[sync] reprise : ${path.basename(destPath)} à ${(startByte / 1048576).toFixed(0)} Mo`)
      }

      fileStream = fs.createWriteStream(tmpPath, { flags: startByte > 0 ? 'a' : 'w' })

      // Sans ce handler, une coupure socket en plein flux (ECONNRESET, serveur qui
      // ferme la connexion) émet un 'error' non géré sur la réponse → exception
      // non capturée dans le main process, donc crash du launcher au lieu d'un
      // simple retry sur le fichier en cours.
      res.on('error', (err) => failed(err))

      // Une erreur d'écriture disque (antivirus, disque plein, fichier verrouillé)
      // laissait sinon la Promise en suspens indéfiniment → blocage sur
      // "Finalisation..." sans jamais résoudre.
      fileStream.on('error', (err) => failed(err))

      resetStall()
      res.on('data', (chunk) => {
        received += chunk.length
        onBytes?.(received)
        resetStall() // réinitialise le timer tant que des données arrivent
        throttle(res, chunk.length)
      })
      res.pipe(fileStream)

      fileStream.on('finish', () => {
        if (done) return
        done = true
        if (stallTimer) clearTimeout(stallTimer)

        // Le stream se termine aussi quand la connexion est coupée proprement au
        // milieu : sans ce contrôle, on copiait un fichier tronqué avant de s'en
        // apercevoir au sha256, après plusieurs minutes de copie inutile.
        const written = sizeOf(tmpPath)
        if (expectedSize && written < expectedSize) {
          return failed(new Error(
            `Téléchargement incomplet : ${path.basename(destPath)} (${written}/${expectedSize} octets), repris à la prochaine tentative`
          ))
        }

        // close() avec callback : garantit que le handle source est libéré
        // avant qu'on commence à lire le fichier pour le copier.
        fileStream.close(() => {
          finalizeFile(tmpPath, destPath, expectedHash, onFinalize).then(resolve, reject)
        })
      })
    })

    req.on('error', (err) => failed(err))
  })
}

// ── Limite de débit (option du joueur) ──────────────────────────────────────
// 0 = illimité. Partagée par tous les flux : on espace la lecture des données reçues.
let speedLimitBps = 0
let throttleAt = 0
export function setSpeedLimit(bytesPerSec) { speedLimitBps = Math.max(0, Number(bytesPerSec) || 0) }
function throttle(res, n) {
  if (!speedLimitBps) return
  const now = Date.now()
  throttleAt = Math.max(throttleAt, now) + (n / speedLimitBps) * 1000
  const wait = throttleAt - now
  if (wait > 25) {
    res.pause()
    setTimeout(() => res.resume(), wait)
  }
}

/**
 * Fin d'un téléchargement : copie du .part vers la destination puis contrôle sha256.
 * Commun au téléchargement simple et au téléchargement en plusieurs flux.
 */
async function finalizeFile(tmpPath, destPath, expectedHash, onFinalize) {
  // Notifie l'UI que le DL est terminé et qu'on écrit sur le disque.
  // safeCopyFile peut prendre plusieurs secondes sur un gros MPQ.
  onFinalize?.()
  console.log(`[sync] écriture : ${path.basename(destPath)}`)
  await safeCopyFile(tmpPath, destPath)
  // Vérification SHA256 post-écriture : détecte les corruptions réseau avant que le joueur tente de jouer.
  // En cas de mismatch, on supprime le fichier ET le .part (et l'état segmenté), puis on throw →
  // downloadFile() retentera un téléchargement complet.
  if (expectedHash) {
    const writtenHash = await sha256File(destPath)
    if (writtenHash !== expectedHash) {
      console.warn(`[sync] SHA256 KO : ${path.basename(destPath)} — corrompu, sera retéléchargé`)
      try { fs.unlinkSync(destPath) } catch {}
      fs.unlink(tmpPath, () => {})
      fs.unlink(tmpPath + '.json', () => {})
      throw new Error(`Fichier corrompu : ${path.basename(destPath)} (sha256 mismatch)`)
    }
    console.log(`[sync] SHA256 OK : ${path.basename(destPath)}`)
  }
  fs.unlink(tmpPath, () => {})
  fs.unlink(tmpPath + '.json', () => {})
}

/**
 * Téléchargement en plusieurs flux (HTTP Range) pour les gros fichiers : N connexions en parallèle, chacune
 * écrit sa tranche à sa place dans un fichier pré-alloué. L'avancement de chaque tranche est mémorisé dans
 * <tmp>.json : une coupure (ou la fermeture du launcher) reprend là où chaque tranche s'était arrêtée.
 * Si le serveur ne gère pas Range, l'erreur NO_RANGE fait basculer sur le téléchargement simple.
 */
function downloadSegmented(url, tmpPath, onBytes, expectedSize, conns) {
  return new Promise((resolve, reject) => {
    const statePath = tmpPath + '.json'
    const segLen = Math.ceil(expectedSize / conns)
    let doneBytes = new Array(conns).fill(0)
    try {
      const st = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      if (st.size === expectedSize && st.n === conns && fs.existsSync(tmpPath) && sizeOf(tmpPath) === expectedSize) doneBytes = st.done
    } catch {}
    if (doneBytes.every((d) => d === 0)) {
      try { fs.unlinkSync(tmpPath) } catch {}
    }
    const fd = fs.openSync(tmpPath, fs.existsSync(tmpPath) ? 'r+' : 'w+')
    if (sizeOf(tmpPath) !== expectedSize) fs.ftruncateSync(fd, expectedSize)
    // Reprise : on annonce tout de suite ce qui est déjà téléchargé, sinon la barre repart à 0 alors que le fichier reprend.
    if (doneBytes.some((d) => d > 0)) onBytes?.(doneBytes.reduce((x, y) => x + y, 0))

    const segStart = (i) => i * segLen
    const segEnd = (i) => Math.min((i + 1) * segLen, expectedSize) - 1
    const total = () => doneBytes.reduce((a, b) => a + b, 0)
    const saveState = () => { try { fs.writeFileSync(statePath, JSON.stringify({ size: expectedSize, n: conns, done: doneBytes })) } catch {} }
    const saveTimer = setInterval(saveState, 2000)

    let finished = false
    const reqs = []
    const stop = (err) => {
      if (finished) return
      finished = true
      clearInterval(saveTimer)
      reqs.forEach((r) => r.destroy())
      saveState()
      try { fs.closeSync(fd) } catch {}
      err ? reject(err) : resolve()
    }

    let remaining = 0
    for (let i = 0; i < conns; i++) {
      const start = segStart(i) + doneBytes[i]
      const end = segEnd(i)
      if (start > end) continue
      remaining++
      const client = url.startsWith('https') ? https : http
      let stall = null
      let pos = start
      const arm = () => {
        if (stall) clearTimeout(stall)
        stall = setTimeout(() => req.destroy(new Error(`Timeout : aucune donnée reçue depuis ${STALL_TIMEOUT_MS / 1000}s`)), STALL_TIMEOUT_MS)
      }
      const req = client.get(url, { headers: { Range: `bytes=${start}-${end}` } }, (res) => {
        if (res.statusCode !== 206) {
          res.resume()
          const e = new Error(res.statusCode === 200 ? 'Le serveur ne gère pas les téléchargements en plusieurs flux' : `HTTP ${res.statusCode} pour ${url}`)
          if (res.statusCode === 200) e.code = 'NO_RANGE'
          return stop(e)
        }
        arm()
        res.on('data', (chunk) => {
          if (finished) return
          arm()
          // Écriture synchrone à la bonne position : simple et sans risque de tranches qui se chevauchent
          // (chunks de ~64 Ko, négligeable devant le débit réseau).
          try { fs.writeSync(fd, chunk, 0, chunk.length, pos) } catch (e) { return stop(e) }
          pos += chunk.length
          doneBytes[i] += chunk.length
          onBytes?.(total())
          throttle(res, chunk.length)
        })
        res.on('error', (e) => stop(e))
        res.on('close', () => { if (!finished && pos !== end + 1) stop(new Error(`Connexion coupée (tranche ${i + 1}/${conns})`)) })
        res.on('end', () => {
          if (stall) clearTimeout(stall)
          if (pos !== end + 1) return stop(new Error(`Tranche ${i + 1}/${conns} incomplète (${pos - segStart(i)}/${end - segStart(i) + 1} octets)`))
          if (--remaining === 0) { stop(null) }
        })
      })
      req.on('error', (e) => stop(e))
      reqs.push(req)
      arm()
    }
    if (remaining === 0) stop(null)
  })
}

/**
 * Télécharge une fois : en plusieurs flux pour les gros fichiers, en un seul flux (avec reprise) sinon.
 */
async function downloadFileOnce(url, destPath, onBytes, onFinalize, expectedHash, expectedSize) {
  if (DOWNLOAD_CONNECTIONS > 1 && expectedSize && expectedSize >= SEGMENT_MIN_BYTES && !segmentedDisabled.has(url)) {
    const tmpPath = tmpPathFor(url, expectedHash) + '.seg'
    fs.mkdirSync(path.dirname(destPath), { recursive: true })
    try {
      await downloadSegmented(url, tmpPath, onBytes, expectedSize, DOWNLOAD_CONNECTIONS)
    } catch (err) {
      if (err.code === 'NO_RANGE') {
        console.warn(`[sync] plusieurs flux refusés par le serveur pour ${path.basename(destPath)} : téléchargement simple`)
        segmentedDisabled.add(url)
        try { fs.unlinkSync(tmpPath) } catch {}
        try { fs.unlinkSync(tmpPath + '.json') } catch {}
        return downloadFileSingle(url, destPath, onBytes, onFinalize, expectedHash, expectedSize)
      }
      throw err
    }
    return finalizeFile(tmpPath, destPath, expectedHash, onFinalize)
  }
  return downloadFileSingle(url, destPath, onBytes, onFinalize, expectedHash, expectedSize)
}
const segmentedDisabled = new Set()
// Octets déjà présents d'un téléchargement en plusieurs flux (pour recaler la barre après un échec)
function segmentedProgress(tmpPath) {
  try { return JSON.parse(fs.readFileSync(tmpPath + '.json', 'utf8')).done.reduce((a, b) => a + b, 0) } catch { return 0 }
}

const MAX_RETRIES = 5
const RETRY_DELAY_MS = 1500

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Télécharge un fichier avec retry automatique (jusqu'à MAX_RETRIES tentatives).
 * Chaque tentative reprend là où la précédente s'est arrêtée grâce au .part
 * conservé : une coupure à 95% d'un MPQ de 4 Go ne refait plus les 95%. C'est
 * aussi pour ça que MAX_RETRIES peut être plus généreux qu'avant — une tentative
 * ratée ne coûte plus un téléchargement complet.
 *
 * onRetry informe l'UI à chaque nouvelle tentative (ex: "Nouvelle tentative 2/5
 * pour patch-3.MPQ").
 */
async function downloadFile(url, destPath, onBytes, onRetry, fileLabel, onFinalize, expectedHash, expectedSize) {
  let lastErr
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      await downloadFileOnce(url, destPath, onBytes, onFinalize, expectedHash, expectedSize)
      return
    } catch (err) {
      lastErr = err
      console.warn(`[sync] échec ${attempt}/${MAX_RETRIES} sur ${fileLabel} : ${err.message}`)
      // La progression repart de ce qui est réellement sur le disque, pas de zéro.
      onBytes?.(Math.max(sizeOf(tmpPathFor(url, expectedHash)), segmentedProgress(tmpPathFor(url, expectedHash) + '.seg')))
      if (attempt < MAX_RETRIES) {
        onRetry?.({ file: fileLabel, attempt: attempt + 1, maxAttempts: MAX_RETRIES, error: err.message })
        await wait(RETRY_DELAY_MS * attempt)
      }
    }
  }
  throw lastErr
}

/**
 * Vérifie qu'il reste assez d'espace disque libre sur le volume d'installPath
 * avant de démarrer un téléchargement potentiellement volumineux. Ajoute une
 * marge de 5% (ou 100 Mo minimum) pour couvrir l'overhead des fichiers temporaires
 * .part et les imprécisions d'estimation.
 */
async function checkDiskSpace(installPath, requiredBytes) {
  if (!requiredBytes) return { ok: true }
  fs.mkdirSync(installPath, { recursive: true })
  let free
  try {
    const stat = await fs.promises.statfs(installPath)
    free = stat.bavail * stat.bsize
  } catch {
    // statfs indisponible (vieille version de Node ou plateforme non supportée) :
    // on ne bloque pas le téléchargement, on ne peut juste pas vérifier en amont.
    return { ok: true, unknown: true }
  }

  const margin = Math.max(requiredBytes * 0.05, 100 * 1024 * 1024)
  const required = requiredBytes + margin

  if (free < required) {
    return { ok: false, free, required }
  }
  return { ok: true, free, required }
}

// ── Jeu en cours d'exécution ────────────────────────────────────────────────
// WoW garde ses patchs (MPQ) ouverts. Remplacer des patchs pendant que le jeu tourne, ou le lancer au milieu
// d'une mise à jour, donne des affichages cassés (objets rétroportés invisibles, modèles manquants…).
// Les nouveaux fichiers sont donc d'abord préparés à côté (*.krashnew), puis mis en place d'un seul coup,
// uniquement quand le jeu est fermé.
function runCmd(cmd, timeout = 8000) {
  return new Promise((resolve) => {
    execCb(cmd, { timeout, windowsHide: true }, (err, stdout) => resolve({ err, out: String(stdout || '') }))
  })
}

const norm = (p) => path.resolve(p).replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')

export async function isGameRunning(installPath) {
  if (process.platform === 'win32') {
    // Chemin de chaque Wow.exe lancé : seul compte celui de CE dossier d'installation (on peut avoir deux copies)
    const ps = await runCmd('powershell -NoProfile -NonInteractive -Command "$p=@(Get-Process -Name Wow -ErrorAction SilentlyContinue); $p.Count; $p | ForEach-Object { $_.Path }"')
    if (!ps.err) {
      const lines = ps.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      const count = parseInt(lines[0], 10) || 0
      if (!count) return false
      const paths = lines.slice(1)
      if (!paths.length) return true // chemin illisible : par prudence on considère que c'est le nôtre
      const root = norm(installPath) + '/'
      return paths.some((x) => (norm(x) + '/').startsWith(root) || norm(path.dirname(x)) + '/' === root)
    }
    const tl = await runCmd('tasklist /FI "IMAGENAME eq Wow.exe" /NH /FO CSV')
    return /"wow\.exe"/i.test(tl.out)
  }
  const r = await runCmd("pgrep -if 'wow\\.exe'")
  return !r.err
}

/** Attend la fermeture du jeu. Retourne true si on a dû attendre. */
async function waitForGameClosed(installPath, onProgress) {
  if (!(await isGameRunning(installPath))) return false
  console.log('[sync] le jeu est lancé : installation des fichiers en pause jusqu\'à sa fermeture')
  onProgress?.({ phase: 'paused-game-running' })
  while (await isGameRunning(installPath)) await wait(2000)
  console.log('[sync] le jeu est fermé : reprise')
  onProgress?.({ phase: 'finalizing', currentFile: 'mise en place des fichiers', filesDone: 0, filesTotal: 1 })
  return true
}

const stagedPath = (dest) => dest + '.krashnew'

/** Un fichier déjà préparé (*.krashnew) lors d'une synchro interrompue est réutilisé s'il est intact. */
async function stagedIsValid(dest, file) {
  const sp = stagedPath(dest)
  try {
    if (fs.statSync(sp).size !== file.size) return false
    // Manifest sans empreinte pour ce fichier : on ne peut contrôler que la taille (sinon un fichier déjà
    // entièrement préparé serait jeté et retéléchargé depuis zéro).
    if (!file.sha256) return true
    return (await sha256File(sp)) === file.sha256
  } catch { return false }
}

async function renameWithRetry(from, to) {
  let lastErr
  for (let i = 1; i <= 5; i++) {
    try { await fs.promises.rename(from, to); return } catch (err) {
      lastErr = err
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err
      await wait(500 * i)
    }
  }
  throw lastErr
}

/**
 * Met en place tous les fichiers préparés, d'un seul coup (quelques secondes), jeu fermé.
 * Retourne true si le jeu a dû être attendu.
 */
async function applyStaged(installPath, files, onProgress) {
  let waited = false
  let pending = files.slice()
  while (pending.length) {
    if (await waitForGameClosed(installPath, onProgress)) waited = true
    const failed = []
    for (const file of pending) {
      const dest = path.join(installPath, file.path)
      try {
        await renameWithRetry(stagedPath(dest), dest)
        if (file.mtime) { try { fs.utimesSync(dest, file.mtime, file.mtime) } catch {} }
      } catch (err) {
        // Fichier verrouillé : le jeu vient sans doute d'être lancé. On repasse par l'attente.
        console.warn(`[sync] mise en place impossible pour ${file.path} (${err.code}) : nouvelle tentative après fermeture du jeu`)
        failed.push(file)
      }
    }
    if (failed.length && failed.length === pending.length && !(await isGameRunning(installPath))) {
      // Dit pourquoi (antivirus détecté, OneDrive, droits…) plutôt qu'un message générique
      let why = ''
      try {
        const { explainLock } = await import('./lockCheck.js')
        why = (await explainLock(installPath, path.join(installPath, failed[0].path), 'EBUSY', {})).message
      } catch {}
      throw new Error(why || `Impossible de remplacer ${failed[0].path} : fichier verrouillé par un autre programme (antivirus ?). Réessaie dans un instant.`)
    }
    pending = failed
  }
  return waited
}

/** Vide le cache d'objets du client (WDB) : sinon il peut garder l'ancienne apparence d'objets modifiés. */
function clearClientCache(installPath) {
  try { fs.rmSync(path.join(installPath, 'Cache', 'WDB'), { recursive: true, force: true }) } catch {}
}

/**
 * Télécharge tous les fichiers manquants/modifiés, avec callback de progression
 * (bytes téléchargés / total) pour alimenter la barre de progression UI.
 */
async function downloadFiles(installPath, files, manifestBaseUrl, totalBytes, onProgress) {
  // Octets des fichiers déjà terminés. La progression affichée vaut toujours
  // completedBytes + ce qui est sur le disque pour le fichier en cours, donc une
  // tentative ratée puis reprise ne fait ni bondir ni chuter la barre.
  let completedBytes = 0
  let downloadedBytes = 0

  // Estimation de vitesse par fenêtre glissante (5 dernières secondes).
  const SPEED_WINDOW_MS = 5000
  const speedSamples = [] // { time: ms, bytes: number }
  let speedBps = 0

  function recordChunk(bytes) {
    if (bytes <= 0) return
    const now = Date.now()
    speedSamples.push({ time: now, bytes })
    while (speedSamples.length > 0 && now - speedSamples[0].time > SPEED_WINDOW_MS) {
      speedSamples.shift()
    }
    if (speedSamples.length >= 2) {
      const windowMs = now - speedSamples[0].time
      const windowBytes = speedSamples.reduce((s, x) => s + x.bytes, 0)
      speedBps = windowMs > 0 ? (windowBytes / windowMs) * 1000 : 0
    }
  }

  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    const url = getUrlForFile(manifestBaseUrl, file.path)
    const finalDest = path.join(installPath, file.path)
    const dest = stagedPath(finalDest) // les fichiers sont préparés à côté, puis mis en place par applyStaged()

    let fileBytes = 0
    const onBytes = (bytesForThisFile) => {
      recordChunk(bytesForThisFile - fileBytes)
      fileBytes = bytesForThisFile
      downloadedBytes = completedBytes + fileBytes
      const remaining = Math.max(0, totalBytes - downloadedBytes)
      const etaSeconds = speedBps > 0 ? Math.round(remaining / speedBps) : null
      onProgress?.({ phase: 'downloading', downloadedBytes, totalBytes, currentFile: file.path, etaSeconds })
    }
    const onRetry = (retryInfo) => {
      onProgress?.({ phase: 'downloading', downloadedBytes, totalBytes, currentFile: file.path, retry: retryInfo })
    }
    const onFinalize = () => {
      onProgress?.({
        phase: 'finalizing',
        currentFile: path.basename(file.path),
        filesDone: i,
        filesTotal: files.length,
        downloadedBytes,
        totalBytes
      })
    }

    try {
      if (await stagedIsValid(finalDest, file)) {
        console.log(`[sync] déjà préparé et intact : ${file.path}`)
      } else {
        await downloadFile(url, dest, onBytes, onRetry, file.path, onFinalize, file.sha256, file.size)
      }
    } catch (primaryErr) {
      // Serveur principal injoignable après tous les retries → tentative sur le fallback
      if (!MANIFEST_FALLBACK_URL) throw primaryErr
      const fallbackUrl = getUrlForFile(MANIFEST_FALLBACK_URL, file.path)
      console.warn(`[sync] fallback pour ${file.path} : ${primaryErr.message}`)
      onProgress?.({ phase: 'downloading', downloadedBytes, totalBytes, currentFile: file.path, fallback: true })
      await downloadFile(fallbackUrl, dest, onBytes, onRetry, file.path, onFinalize, file.sha256, file.size)
    }

    completedBytes += file.size
    downloadedBytes = completedBytes

  }
}

/**
 * Retourne la liste des fichiers qui étaient dans le manifest précédent mais
 * qui ne sont plus dans le manifest actuel. Ce sont des candidats à la suppression
 * (patches retirés côté serveur), mais on ne supprime RIEN automatiquement —
 * c'est le joueur qui confirme via le bouton "Nettoyer" dans Options.
 *
 * On utilise uniquement prevManifestFiles (fichiers que le launcher a lui-même
 * posés) pour ne jamais proposer de supprimer les patches HD ou addons custom
 * ajoutés manuellement par le joueur.
 */
export function findObsoleteFiles(installPath, prevManifestFiles, currentManifest) {
  if (!prevManifestFiles || !prevManifestFiles.length) return []
  const currentSet = new Set(currentManifest.files.map(f => f.path))
  return prevManifestFiles.filter(rel => {
    if (currentSet.has(rel)) return false
    if (isNeverSynced(rel)) return false
    return fs.existsSync(path.join(installPath, rel))
  })
}

/**
 * Supprime les fichiers passés en paramètre (liste explicitement confirmée par
 * le joueur via l'UI). Appelé uniquement après confirmation dans Options.
 */
export function deleteObsoleteFiles(installPath, files) {
  const removed = []
  for (const rel of files) {
    const full = path.join(installPath, rel)
    try {
      fs.unlinkSync(full)
      removed.push(rel)
      console.log(`[cleanup] supprimé : ${rel}`)
    } catch (err) {
      console.warn(`[cleanup] impossible de supprimer ${rel} : ${err.message}`)
    }
  }
  return removed
}

/**
 * Fichiers et addons RETIRÉS, déclarés par le serveur dans le manifest :
 *   "obsolete": ["Data/Patch-ZZZ2.mpq", "Interface/AddOns/KrashlandForge", ...]
 * Contrairement à findObsoleteFiles (qui dépend de l'historique des synchros du joueur),
 * cette liste s'applique à TOUS les joueurs, quelle que soit leur version de départ.
 *
 * Garde-fous : seuls sont acceptés
 *   - un patch MPQ : Data/<nom>.mpq ou Data/<locale>/<nom>.mpq ;
 *   - un dossier d'addon : Interface/AddOns/<Nom> (jamais Blizzard_*).
 * Une entrée qui figure aussi dans manifest.files (ou dont un fichier y figure) est ignorée,
 * et rien ne peut sortir du dossier d'installation. Un fichier verrouillé (jeu ouvert) est
 * simplement réessayé à la synchro suivante.
 */
/**
 * Nettoyage unique des anciens patchs listés dans config.LEGACY_PATCHES (voir config.js). Retourne
 * { done, removed } : done=false si on n'a pas pu agir (jeu lancé, manifest injoignable) -> à retenter plus tard.
 */
export async function legacyCleanup(installPath) {
  if (!installPath || !fs.existsSync(path.join(installPath, 'Data'))) return { done: false, removed: [] }
  if (await isGameRunning(installPath)) return { done: false, removed: [], reason: 'jeu lancé' }
  let manifest
  try { manifest = await fetchManifest() } catch (err) { return { done: false, removed: [], reason: err.message } }
  const removed = removeRetiredFiles(installPath, { files: manifest.files, obsolete: [] }, config.LEGACY_PATCHES)
  // Fichiers restants malgré la suppression (verrouillés) : on réessaiera
  const left = config.LEGACY_PATCHES.filter((rel) => {
    const inManifest = manifest.files.some((f) => f.path.toLowerCase() === rel.toLowerCase())
    return !inManifest && fs.existsSync(path.join(installPath, rel))
  })
  return { done: left.length === 0, removed }
}

export function removeRetiredFiles(installPath, manifest, extraList = []) {
  const list = [...(Array.isArray(manifest?.obsolete) ? manifest.obsolete : []), ...extraList]
  const removed = []
  if (!list.length) return removed
  const kept = (manifest.files || []).map(f => String(f.path).replace(/\\/g, '/').toLowerCase())
  const root = path.resolve(installPath)
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const rel = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
    if (!rel || rel.includes('..') || rel.includes(':')) continue
    const low = rel.toLowerCase()
    const isPatch = /^data\/([a-z]{4}\/)?(custom\/)?[^/]+\.mpq$/i.test(rel)
    const isAddon = /^interface\/addons\/[^/]+$/i.test(rel) && !/^interface\/addons\/blizzard_/i.test(rel)
    if (!isPatch && !isAddon) {
      console.warn(`[retired] entrée refusée (type non autorisé) : ${rel}`)
      continue
    }
    if (kept.some(k => k === low || k.startsWith(low + '/'))) {
      console.warn(`[retired] entrée ignorée (présente aussi dans le manifest) : ${rel}`)
      continue
    }
    const full = path.resolve(root, rel)
    if (!full.toLowerCase().startsWith((root + path.sep).toLowerCase())) continue
    try {
      if (!fs.existsSync(full)) continue
      if (isPatch) fs.unlinkSync(full)
      else fs.rmSync(full, { recursive: true, force: true })
      removed.push(rel)
      console.log(`[retired] supprimé : ${rel}`)
    } catch (err) {
      console.warn(`[retired] impossible de supprimer ${rel} (réessai à la prochaine synchro) : ${err.message}`)
    }
  }
  return removed
}

function ensureRealmlist(installPath) {
  // Le seul realmlist.wtf réellement lu par le client 3.3.5 est celui dans
  // Data/<locale>/ — celui qu'on écrivait par erreur à la racine du dossier
  // d'install n'a jamais été pris en compte par le jeu, et est supprimé ici
  // chez les joueurs qui l'ont déjà (inutile, ne sert à rien).
  const legacyRootPath = path.join(installPath, 'realmlist.wtf')
  if (fs.existsSync(legacyRootPath)) {
    try {
      fs.unlinkSync(legacyRootPath)
    } catch {
      // Pas bloquant si la suppression échoue (ex: fichier verrouillé) —
      // il reste juste un fichier orphelin inoffensif.
    }
  }

  const realmlistPath = path.join(installPath, 'Data', REALMLIST_LOCALE, 'realmlist.wtf')
  // On n'écrase jamais ce fichier s'il existe déjà (au cas où le joueur l'a custom)
  if (!fs.existsSync(realmlistPath)) {
    fs.mkdirSync(path.dirname(realmlistPath), { recursive: true })
    fs.writeFileSync(realmlistPath, REALMLIST + '\r\n')
  }
}

/**
 * Détecte si un chemin est dans un dossier synchronisé par un client cloud.
 * OneDrive & co tiennent un lock FILE_SHARE_READ sans FILE_SHARE_DELETE sur les
 * fichiers en cours d'upload → fs.copyFile ET fs.unlink échouent avec EPERM.
 * Les gros fichiers MPQ peuvent rester lockés plusieurs minutes : aucun retry
 * ne suffit. La solution : suspendre le client cloud le temps du téléchargement.
 */
function isCloudSyncedPath(p) {
  const n = p.toLowerCase().replace(/\\/g, '/')
  return (
    n.includes('/onedrive/') ||
    n.includes('/onedrive - ') || // OneDrive pro "OneDrive - Entreprise"
    n.includes('/dropbox/') ||
    n.includes('/google drive/') ||
    n.includes('/icloud drive/')
  )
}

/**
 * Tue le process OneDrive pour libérer tous ses locks fichiers avant le DL.
 * C'est l'approche utilisée par Steam et Epic Games : on suspend le client cloud
 * le temps de l'installation, puis on le relance via resumeCloudSync().
 * On ignore les erreurs (OneDrive peut ne pas être lancé).
 */
async function suspendCloudSync() {
  return new Promise((resolve) => {
    execCb('taskkill /f /im OneDrive.exe', () => resolve())
  })
}

/**
 * Relance OneDrive après l'installation. On cherche l'exe dans les emplacements
 * standards Windows ; si on ne trouve pas, on laisse l'utilisateur le relancer
 * manuellement (il réapparaît au prochain redémarrage de toute façon).
 */
function resumeCloudSync() {
  const candidates = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'OneDrive', 'OneDrive.exe'),
    'C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe',
  ].filter(Boolean)

  for (const exe of candidates) {
    try {
      if (fs.existsSync(exe)) {
        const child = spawn(exe, [], { detached: true, stdio: 'ignore' })
        child.unref()
        return
      }
    } catch {}
  }
}

/**
 * Point d'entrée principal : vérifie + télécharge si besoin.
 * onProgress(payload) est appelé régulièrement pour mettre à jour l'UI.
 * confirmDownload({ totalBytes, fileCount }) doit résoudre true/false ; s'il
 * n'est pas fourni, le téléchargement démarre sans demander.
 */
export async function syncGame(installPath, onProgress, confirmDownload, opts = {}) {
  let gameWasRunning = false
  onProgress?.({ phase: 'fetching-manifest' })
  const manifest = await fetchManifest()

  onProgress?.({ phase: 'checking', checked: 0, total: manifest.files.length })
  const diff = await diffManifest(installPath, manifest, onProgress, !!opts.strict)
  const toDownload = diff.toDownload
  let totalBytes = diff.totalBytes
  // Fichiers signalés défectueux par une vérification complète précédente : à retélécharger même si taille et
  // date semblent bonnes.
  for (const rel of opts.force || []) {
    const f = manifest.files.find((x) => x.path === rel)
    if (f && !toDownload.includes(f)) { toDownload.push(f); totalBytes += f.size }
  }

  // Fichiers préparés lors d'une synchro précédente qui ne servent plus (déjà à jour ou retirés du manifest)
  const needed = new Set(toDownload.map((f) => f.path))
  for (const f of manifest.files) {
    if (needed.has(f.path)) continue
    try { fs.unlinkSync(stagedPath(path.join(installPath, f.path))) } catch {}
  }

  if (toDownload.length) {
    // Au-delà du seuil, on demande l'accord du joueur avant de lancer le
    // téléchargement : partir sur 20 Go sans prévenir, alors qu'il voulait juste
    // jouer, n'est pas acceptable. En dessous (petit patch), on ne l'embête pas.
    if (confirmDownload && totalBytes >= CONFIRM_THRESHOLD_BYTES) {
      const accepted = await confirmDownload({ totalBytes, fileCount: toDownload.length })
      if (!accepted) {
        console.log(`[sync] téléchargement refusé par le joueur (${toDownload.length} fichiers, ${totalBytes} octets)`)
        onProgress?.({ phase: 'cancelled', totalBytes, fileCount: toDownload.length })
        return { cancelled: true, updated: 0, version: manifest.version, totalBytes, fileCount: toDownload.length }
      }
    }

    const space = await checkDiskSpace(installPath, totalBytes)
    if (!space.ok) {
      const freeMB = (space.free / 1024 / 1024).toFixed(0)
      const requiredMB = (space.required / 1024 / 1024).toFixed(0)
      throw new Error(
        `Espace disque insuffisant : ${freeMB} Mo disponibles, ${requiredMB} Mo nécessaires. Libère de l'espace puis réessaie.`
      )
    }

    // Si le dossier d'install est dans un cloud sync (OneDrive, Dropbox…), on
    // suspend le client cloud le temps du téléchargement pour libérer ses locks.
    // Même approche que Steam / Epic Games : taskkill + respawn après le sync.
    // Sans ça, fs.copyFile vers un fichier MPQ en cours d'upload → EPERM, car
    // OneDrive tient un lock FILE_SHARE_READ sans FILE_SHARE_DELETE.
    const inCloud = isCloudSyncedPath(installPath)
    if (inCloud) {
      onProgress?.({ phase: 'suspending-cloud-sync' })
      await suspendCloudSync()
      // Courte pause pour laisser le process OneDrive terminer et libérer ses handles
      await new Promise(r => setTimeout(r, 1500))
    }

    onProgress?.({ phase: 'downloading', downloadedBytes: 0, totalBytes })
    try {
      // 1) préparation à côté (le jeu peut être lancé : il voit encore l'ancien jeu, cohérent)
      await downloadFiles(installPath, toDownload, MANIFEST_URL, totalBytes, onProgress)
      // 2) mise en place d'un seul coup, uniquement jeu fermé (en pause tant qu'il tourne)
      gameWasRunning = await applyStaged(installPath, toDownload, onProgress)
      clearClientCache(installPath)
    } finally {
      // On redémarre OneDrive quoi qu'il arrive (succès ou erreur de téléchargement)
      if (inCloud) resumeCloudSync()
    }
  }

  ensureRealmlist(installPath)

  // Retire les patchs et addons que le serveur déclare obsolètes (liste "obsolete" du manifest), jeu fermé
  if (manifest.obsolete?.length) await waitForGameClosed(installPath, onProgress)
  const retired = removeRetiredFiles(installPath, manifest)

  onProgress?.({ phase: 'ready' })
  return { updated: toDownload.length, retired, gameWasRunning, version: manifest.version, manifestFiles: manifest.files.map(f => f.path) }
}

// Exposé pour les tests uniquement
export { downloadFile as _downloadFile }
