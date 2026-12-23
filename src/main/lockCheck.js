import fs from 'fs'
import path from 'path'
import { exec as execCb } from 'child_process'
import { isGameRunning } from './gameManager.js'

/**
 * Contrôle « les fichiers du jeu sont-ils utilisables ? » avant de lancer Wow.exe, et vidage du cache avec
 * message clair. Le client ignore silencieusement un patch qu'il ne parvient pas à ouvrir au démarrage
 * (apparences manquantes, montures invisibles) : on préfère donc dire POURQUOI un fichier est bloqué plutôt que
 * de lancer un jeu à moitié chargé.
 */

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const LOCK_CODES = ['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY', 'UNKNOWN']

// Processus d'antivirus connus (nom du processus, sans .exe, en minuscules) -> nom lisible
const ANTIVIRUS = {
  msmpeng: 'Windows Defender', avastsvc: 'Avast', avgsvc: 'AVG', avp: 'Kaspersky', mcshield: 'McAfee', mfemms: 'McAfee',
  mfeavsvc: 'McAfee', nortonsecurity: 'Norton', nortonsvc: 'Norton', ns: 'Norton', bdagent: 'Bitdefender', vsserv: 'Bitdefender',
  bdservicehost: 'Bitdefender', ekrn: 'ESET', mbamservice: 'Malwarebytes', sophosfilescanner: 'Sophos', savservice: 'Sophos',
  avguard: 'Avira', fsav: 'F-Secure', fshoster32: 'F-Secure', pccntmon: 'Trend Micro', coreserviceshell: 'Trend Micro',
  cavwp: 'Comodo', cmdagent: 'Comodo', psanhost: 'Panda', wrsa: 'Webroot', egui: 'ESET', avastui: 'Avast'
}

function run(cmd, timeout = 8000) {
  return new Promise((resolve) => {
    execCb(cmd, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => resolve({ err, out: String(stdout || '') }))
  })
}

async function runningProcessNames() {
  if (process.platform !== 'win32') return []
  const r = await run('powershell -NoProfile -NonInteractive -Command "Get-Process | ForEach-Object { $_.Name }"')
  if (r.err) return []
  return r.out.split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter(Boolean)
}

/** Tous les patchs du jeu (Data/*.mpq et sous-dossiers de langue, majuscules/minuscules confondues). */
export function listPatchFiles(installPath) {
  const out = []
  const walk = (dir, depth) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) { if (depth < 2 && !e.name.startsWith('_')) walk(full, depth + 1) }
      else if (/\.mpq$/i.test(e.name)) out.push(full)
    }
  }
  walk(path.join(installPath, 'Data'), 0)
  return out
}

/** Essaie d'ouvrir le fichier comme le fera le jeu. Retourne null si tout va bien, sinon { code, detail }. */
async function probeFile(file) {
  let fh
  try {
    fh = await fs.promises.open(file, 'r')
    const st = await fh.stat()
    if (st.size === 0) return { code: 'EMPTY' }
    const buf = Buffer.alloc(4)
    await fh.read(buf, 0, 4, 0)
    // Un MPQ commence par "MPQ" + 0x1A ou 0x1B
    if (buf.toString('latin1', 0, 3) !== 'MPQ') return { code: 'BADHEADER' }
    return null
  } catch (err) {
    return { code: err.code || 'UNKNOWN', detail: err.message }
  } finally {
    try { await fh?.close() } catch {}
  }
}

/** Explique, en français, pourquoi un fichier est bloqué. `ctx.launcherBusy` : le launcher installe lui-même une mise à jour. */
export async function explainLock(installPath, file, code, ctx = {}) {
  const rel = path.relative(installPath, file).replace(/\\/g, '/') || path.basename(file)

  if (code === 'EMPTY' || code === 'BADHEADER') {
    return { cause: 'corrupted', message: `Le fichier ${rel} est incomplet ou abîmé. Clique sur Options > « Vérifier à nouveau les fichiers » pour le retélécharger.` }
  }
  if (code === 'ENOENT') {
    return { cause: 'missing', message: `Le fichier ${rel} est introuvable. Clique sur Options > « Vérifier à nouveau les fichiers » pour le retélécharger.` }
  }
  if (await isGameRunning(installPath)) {
    return {
      cause: 'game',
      message: `Le jeu est déjà ouvert (ou encore en train de se fermer) : il garde ${rel} bloqué. Ferme-le complètement ` +
        '(vérifie dans le Gestionnaire des tâches qu\'il ne reste aucun « Wow.exe »), puis clique à nouveau sur Jouer.'
    }
  }
  if (ctx.launcherBusy) {
    return { cause: 'launcher', message: `Le launcher est en train de mettre à jour ${rel}. Attends la fin de la mise à jour, puis clique sur Jouer.` }
  }
  if (!LOCK_CODES.includes(code)) {
    return { cause: 'other', message: `Impossible de lire ${rel} (${code}). Clique sur Options > « Copier le diagnostic » et envoie-le sur le Discord.` }
  }

  const names = await runningProcessNames()
  if (/onedrive|dropbox|google drive|googledrive/i.test(installPath) && names.some((n) => /^(onedrive|dropbox|googledrivefs)$/.test(n))) {
    return {
      cause: 'cloud',
      message: `Le dossier du jeu est dans un dossier synchronisé (OneDrive, Dropbox ou Google Drive), qui est en train de traiter ${rel}. ` +
        'Attends la fin de la synchronisation puis réessaie. Le mieux est de sortir le jeu de ce dossier (par exemple C:\\Jeux\\Krashland).'
    }
  }
  const avs = [...new Set(names.map((n) => ANTIVIRUS[n]).filter(Boolean))]
  if (avs.length) {
    return {
      cause: 'antivirus',
      antivirus: avs,
      message: `Le fichier ${rel} est verrouillé, très probablement par ton antivirus (${avs.join(', ')}) qui l'analyse. ` +
        'Attends une minute puis réessaie. Pour que ça n\'arrive plus : ajoute le dossier du jeu aux exclusions de l\'antivirus (Sécurité Windows > Protection contre les virus > Exclusions).'
    }
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return {
      cause: 'permissions',
      message: `Windows refuse l'accès à ${rel} (droits insuffisants). Évite d'installer le jeu dans « Program Files » et vérifie que ton compte peut écrire dans le dossier du jeu.`
    }
  }
  return { cause: 'other-program', message: `Le fichier ${rel} est utilisé par un autre programme. Ferme les programmes qui pourraient l'utiliser (explorateur de fichiers, outil de sauvegarde…), puis réessaie.` }
}

/**
 * Teste tous les patchs avant le lancement. Les fichiers verrouillés sont réessayés pendant `maxWaitMs` (un antivirus qui
 * analyse un fichier le libère en général au bout de quelques secondes). Retourne { ok } ou { ok:false, error, problems }.
 */
export async function checkClientFiles(installPath, { maxWaitMs = 10000, launcherBusy = false, onWait } = {}) {
  const files = listPatchFiles(installPath)
  const started = Date.now()
  let pending = files
  let results = []
  let announced = false
  for (;;) {
    results = []
    for (const f of pending) {
      const r = await probeFile(f)
      if (r) results.push({ file: f, ...r })
    }
    const locked = results.filter((r) => LOCK_CODES.includes(r.code))
    // Les fichiers abîmés ne se réparent pas en attendant ; seuls les verrous méritent une nouvelle tentative.
    if (!locked.length || Date.now() - started >= maxWaitMs) break
    if (!announced) { announced = true; onWait?.(locked.length) }
    pending = locked.map((r) => r.file)
    await wait(1000)
  }
  if (!results.length) return { ok: true, checked: files.length }

  const problems = []
  for (const r of results) {
    const why = await explainLock(installPath, r.file, r.code, { launcherBusy })
    problems.push({ file: path.relative(installPath, r.file).replace(/\\/g, '/'), code: r.code, ...why })
  }
  const first = problems[0]
  const more = problems.length > 1 ? ` (${problems.length} fichiers concernés)` : ''
  console.warn(`[lock] ${problems.length} fichier(s) inutilisable(s) :`, problems.map((p) => `${p.file}=${p.code}/${p.cause}`).join(', '))
  return { ok: false, error: first.message + more, problems }
}

/** Taille totale d'un dossier (pour dire au joueur ce qui a été libéré). */
function folderSize(dir) {
  let total = 0
  const walk = (d) => {
    let entries
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else { try { total += fs.statSync(p).size } catch {} }
    }
  }
  walk(dir)
  return total
}

/**
 * Vide le cache du client (Cache/WDB : objets, créatures…). Le jeu le reconstruit seul. Refus clair si le jeu est ouvert
 * (il garde ces fichiers ouverts et les réécrit en se fermant, ce qui annulerait le nettoyage).
 */
export async function clearGameCache(installPath) {
  if (await isGameRunning(installPath)) {
    return {
      ok: false, cause: 'game',
      error: 'Le jeu est ouvert : il faut le fermer complètement avant de vider le cache (sinon il le réécrit en se fermant). ' +
        'Ferme-le, vérifie dans le Gestionnaire des tâches qu\'il ne reste aucun « Wow.exe », puis réessaie.'
    }
  }
  const dir = path.join(installPath, 'Cache', 'WDB')
  if (!fs.existsSync(dir)) return { ok: true, freedBytes: 0, message: 'Le cache était déjà vide.' }
  const before = folderSize(dir)
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 })
  } catch (err) {
    const why = await explainLock(installPath, dir, err.code, {})
    return { ok: false, cause: why.cause, error: `Impossible de vider le cache. ${why.message}` }
  }
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
    const why = await explainLock(installPath, dir, 'EBUSY', {})
    return { ok: false, cause: why.cause, error: `Le cache n'a pas pu être entièrement vidé. ${why.message}` }
  }
  return { ok: true, freedBytes: before, message: 'Cache du jeu vidé. Il sera reconstruit au prochain lancement (le premier chargement peut être un peu plus long).' }
}
