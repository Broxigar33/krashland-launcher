// Rapport de diagnostic : tout ce qu'il faut pour comprendre un problème chez un joueur, en texte à copier-coller.
// Aucune donnée personnelle (pas de compte, pas de mot de passe, pas d'adresse e-mail).
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import axios from 'axios'
import config from './config.js'
import { checkClientFiles } from './lockCheck.js'

function sha256Short(file) {
  return new Promise((resolve) => {
    const h = crypto.createHash('sha256')
    const s = fs.createReadStream(file)
    s.on('data', (d) => h.update(d))
    s.on('end', () => resolve(h.digest('hex').slice(0, 12)))
    s.on('error', () => resolve('?'))
  })
}

const mb = (n) => (n / 1048576).toFixed(1) + ' Mo'

export async function buildDiagnostic({ appVersion, installPath, manifestVersion, installVerified, sigRequired, speedLimit, legacyCleanup, legacyRemoved }) {
  const L = []
  L.push('=== Diagnostic Krashland Launcher ===')
  L.push(`Date : ${new Date().toISOString()}`)
  L.push(`Launcher : ${appVersion} | ${process.platform} ${os.release()} ${process.arch} | Electron ${process.versions.electron}`)
  L.push(`Manifest local : ${manifestVersion || 'aucun'} | vérifié : ${installVerified ? 'oui' : 'non'} | signature exigée : ${sigRequired ? 'oui' : 'non'}`)
  L.push(`Nettoyage des anciens patchs : ${legacyCleanup}${legacyRemoved?.length ? ' (supprimés : ' + legacyRemoved.join(', ') + ')' : ''}`)
  L.push(`Limite de débit : ${speedLimit ? speedLimit + ' Mo/s' : 'aucune'}`)

  let remote = null
  try {
    const { data } = await axios.get(config.MANIFEST_URL, { timeout: 8000 })
    remote = data
    L.push(`Manifest serveur : ${data.version} (${(data.files || []).length} fichiers)`)
  } catch (e) { L.push(`Manifest serveur : INJOIGNABLE (${e.message})`) }
  try {
    const { data } = await axios.get(`${config.API_BASE_URL}/status`, { timeout: 8000 })
    L.push(`Serveur de jeu : ${data.online ? 'en ligne' : 'hors ligne'}`)
  } catch (e) { L.push(`Statut serveur : indisponible (${e.message})`) }

  if (!installPath) {
    L.push('Dossier du jeu : NON DÉFINI')
    return L.join('\n')
  }
  L.push(`Dossier du jeu : ${installPath}`)
  try {
    const st = await fs.promises.statfs(installPath)
    L.push(`Espace libre : ${mb(st.bavail * st.bsize)}`)
  } catch {}

  const exe = path.join(installPath, 'Wow.exe')
  if (fs.existsSync(exe)) L.push(`Wow.exe : ${mb(fs.statSync(exe).size)} sha256=${await sha256Short(exe)}`)
  else L.push('Wow.exe : ABSENT')
  for (const f of ['WarcraftXL.dll', 'd3d9.dll', 'WarcraftXL.cfg']) {
    const p = path.join(installPath, f)
    L.push(`${f} : ${fs.existsSync(p) ? mb(fs.statSync(p).size) : 'absent'}`)
  }

  const dataDir = path.join(installPath, 'Data')
  if (fs.existsSync(dataDir)) {
    const names = fs.readdirSync(dataDir, { withFileTypes: true })
    const mpq = names.filter((e) => e.isFile() && /\.mpq$/i.test(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b))
    L.push(`Patchs dans Data (${mpq.length}) :`)
    for (const n of mpq) L.push(`  ${n}  ${mb(fs.statSync(path.join(dataDir, n)).size)}`)
    const lower = new Map()
    for (const n of mpq) { const k = n.toLowerCase(); lower.set(k, (lower.get(k) || 0) + 1) }
    const dup = [...lower].filter(([, c]) => c > 1).map(([k]) => k)
    if (dup.length) L.push(`⚠ Fichiers en double (casse différente) : ${dup.join(', ')}`)
    const rl = path.join(dataDir, config.REALMLIST_LOCALE, 'realmlist.wtf')
    L.push(`realmlist.wtf : ${fs.existsSync(rl) ? fs.readFileSync(rl, 'utf8').trim() : 'ABSENT'}`)
  } else L.push('Dossier Data : ABSENT')

  // Les patchs sont-ils lisibles par le jeu ? (verrou antivirus, jeu ouvert, fichier abîmé…)
  try {
    const chk = await checkClientFiles(installPath, { maxWaitMs: 0 })
    if (chk.ok) L.push(`✔ Tous les patchs sont lisibles (${chk.checked} contrôlés)`)
    else {
      L.push(`⚠ ${chk.problems.length} patch(s) inutilisable(s) :`)
      chk.problems.slice(0, 10).forEach((p) => L.push(`  ${p.file} : ${p.code} (${p.cause}${p.antivirus ? ' : ' + p.antivirus.join(', ') : ''})`))
    }
  } catch (err) { L.push('Contrôle de lecture des patchs impossible : ' + err.message) }

  // Contrôle des fichiers du jeu par rapport au manifest du serveur (présence + taille, sans tout relire)
  if (remote && Array.isArray(remote.files)) {
    const bad = []
    for (const f of remote.files) {
      try {
        const sz = fs.statSync(path.join(installPath, f.path)).size
        if (sz !== f.size) bad.push(`${f.path} : taille ${sz} au lieu de ${f.size}`)
      } catch { bad.push(`${f.path} : ABSENT`) }
    }
    L.push(bad.length ? `⚠ ${bad.length} fichier(s) différent(s) du serveur :` : '✔ Tous les fichiers du manifest sont présents avec la bonne taille')
    bad.slice(0, 20).forEach((b) => L.push('  ' + b))
    const left = []
    const walk = (dir, depth = 0) => {
      if (depth > 3) return
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full, depth + 1)
        else if (/\.krashnew$/i.test(e.name)) left.push(path.relative(installPath, full))
      }
    }
    try { walk(dataDir) } catch {}
    if (left.length) L.push(`Mise à jour interrompue (fichiers préparés non installés) : ${left.join(', ')}`)
  }

  const addons = path.join(installPath, 'Interface', 'AddOns')
  if (fs.existsSync(addons)) {
    L.push('Addons : ' + fs.readdirSync(addons).filter((n) => !/^blizzard_/i.test(n)).join(', '))
  }
  return L.join('\n')
}
