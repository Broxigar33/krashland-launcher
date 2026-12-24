import { app, shell, BrowserWindow, ipcMain, dialog } from 'electron'
import { join } from 'path'
import fs from 'fs'
import Store from 'electron-store'
import { setupLogging } from './logger.js'
import { legacyCleanup, isGameRunning, syncGame, fetchManifest, diffManifest, fetchManifestVersion, quickCheck, findObsoleteFiles, deleteObsoleteFiles, setSignatureRequired, wasLastManifestSigned, setSpeedLimit } from './gameManager.js'
import { buildDiagnostic } from './diagnostic.js'
import { launchGame } from './gameLauncher.js'
import { checkClientFiles, clearGameCache } from './lockCheck.js'
import { fetchYoutubeVideos } from './youtube.js'
import { checkGameServer } from './serverStatus.js'
import { setupAutoUpdate } from './autoUpdate.js'
import config from './config.js'

const store = new Store({
  encryptionKey: 'krashland-launcher-local-store' // chiffrement local basique (anti-lecture en clair sur disque)
})

let mainWindow = null

/**
 * Envoi vers le renderer résistant à la destruction de la fenêtre.
 * Un sync tourne pendant plusieurs minutes : si la fenêtre disparaît entre-temps
 * (fermeture par le joueur, redémarrage déclenché par l'auto-update du launcher),
 * le prochain event de progression appelait send() sur un WebContents détruit →
 * "TypeError: Object has been destroyed" non capturé → boîte d'erreur Electron.
 * isDestroyed() seul ne suffit pas : la destruction peut survenir côté natif entre
 * le test et l'envoi, d'où le try/catch.
 */
function safeSend(sender, channel, payload) {
  if (!sender || sender.isDestroyed()) return
  try {
    sender.send(channel, payload)
  } catch {
    // fenêtre détruite entre-temps : la progression n'intéresse plus personne
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 680,
    minWidth: 900,
    minHeight: 560,
    frame: false,
    backgroundColor: '#0d0a04',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow.show())

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// Expose au renderer la config publique (URL API, liens) résolue par le main process —
// seule source de vérité pour KRASH_API_URL, utilisée pour les news et la synchro du jeu.
// Aucune donnée sensible ici (pas de token, pas de clé).
ipcMain.handle('config:get', () => ({
  apiBaseUrl: config.API_BASE_URL,
  websiteUrl: config.WEBSITE_URL,
  discordUrl: config.DISCORD_URL,
  voteUrl: config.VOTE_URL,
  youtubeUrl: config.YOUTUBE_URL,
  instagramUrl: config.INSTAGRAM_URL,
  facebookUrl: config.FACEBOOK_URL,
  twitchUrl: config.TWITCH_URL,
  tiktokUrl: config.TIKTOK_URL,
  appVersion: app.getVersion()
}))

ipcMain.handle('youtube:list', (_e, force) => fetchYoutubeVideos(!!force))
ipcMain.handle('server:check', (_e, host, port) => checkGameServer(host, port))

ipcMain.on('window:minimize', () => mainWindow?.minimize())
ipcMain.on('window:close', () => mainWindow?.close())
ipcMain.on('window:maximize-toggle', () => {
  if (!mainWindow) return
  if (mainWindow.isMaximized()) mainWindow.unmaximize()
  else mainWindow.maximize()
})

// Liste blanche : empêche le renderer de lire/écrire des clés arbitraires via ce canal générique.
const STORE_ALLOWED_KEYS = new Set(['game.installPath', 'game.installVerified', 'game.manifestVersion', 'game.speedLimit'])

ipcMain.handle('store:get', (_e, key) => {
  if (!STORE_ALLOWED_KEYS.has(key)) return undefined
  return store.get(key)
})
ipcMain.handle('store:set', (_e, key, value) => {
  if (!STORE_ALLOWED_KEYS.has(key)) return false
  store.set(key, value)
  return true
})
ipcMain.handle('store:delete', (_e, key) => {
  if (!STORE_ALLOWED_KEYS.has(key)) return false
  store.delete(key)
  return true
})


// Réglages réseau appliqués avant chaque opération :
//  - limite de débit choisie par le joueur (Mo/s, 0 = illimité) ;
//  - signature du manifest : dès qu'un manifest signé a été vu sur ce poste, la signature devient obligatoire
//    (un pirate ne peut plus la faire « disparaître »).
function applyNetSettings() {
  setSpeedLimit((Number(store.get('game.speedLimit')) || 0) * 1024 * 1024)
  setSignatureRequired(!!store.get('manifest.sigRequired'))
}
function rememberSignature() {
  if (wasLastManifestSigned() && !store.get('manifest.sigRequired')) store.set('manifest.sigRequired', true)
}

// Une vérification complète (lecture et hash de tous les fichiers) est exigée UNE fois par version de ce
// numéro, avant le premier lancement du jeu : elle repère les patchs tronqués ou abîmés laissés par d'anciennes
// mises à jour (cause d'objets rétroportés mal affichés). Changer ce numéro la redemande à tous les joueurs.
const STRICT_VERIFY_VERSION = '1.0.9'

let syncInProgress = false
let verifyInProgress = false

/**
 * Vérification complète en arrière-plan (lecture seule, un fichier à la fois pour ne pas gêner le jeu) :
 * hash de chaque fichier du manifest, sans se fier aux dates. Ne modifie rien : s'il y a des fichiers
 * défectueux, ils sont mémorisés et le launcher propose de les corriger (l'installation attend la fermeture
 * du jeu). Une vérification interrompue (launcher fermé) sera relancée à la prochaine ouverture.
 */
async function verifyInBackground(installPath, sender) {
  if (verifyInProgress) return
  verifyInProgress = true
  const send = (payload) => safeSend(sender, 'verify:status', payload)
  try {
    applyNetSettings()
    const manifest = await fetchManifest()
    rememberSignature()
    send({ phase: 'running', checked: 0, total: manifest.files.length })
    const { toDownload, totalBytes, unverified } = await diffManifest(
      installPath, manifest,
      (p) => send({ phase: 'running', checked: p.checked, total: p.total, etaSeconds: p.etaSeconds }),
      true, 1
    )
    if (!toDownload.length) {
      store.set('verify.strictDone', STRICT_VERIFY_VERSION)
      store.delete('verify.strictBad')
      send({ phase: 'ok', unverified: unverified?.length || 0 })
      setTimeout(() => mainWindow?.close(), 5000)
    } else {
      store.set('verify.strictBad', toDownload.map((f) => f.path))
      console.warn(`[verify] ${toDownload.length} fichier(s) défectueux :`, toDownload.map((f) => f.path).join(', '))
      send({ phase: 'problem', count: toDownload.length, totalBytes, files: toDownload.slice(0, 6).map((f) => f.path) })
    }
  } catch (err) {
    console.warn('[verify] vérification impossible :', err.message)
    send({ phase: 'error', error: err.message })
  } finally {
    verifyInProgress = false
  }
}

/**
 * Demande au renderer si le joueur accepte le téléchargement, et attend sa
 * réponse. Si la fenêtre disparaît entre-temps, on résout false plutôt que de
 * laisser le sync suspendu indéfiniment (syncInProgress serait bloqué à true
 * pour toute la session).
 */
function askDownloadConfirmation(sender, payload) {
  return new Promise((resolve) => {
    if (!sender || sender.isDestroyed()) return resolve(false)

    let settled = false
    const finish = (accepted) => {
      if (settled) return
      settled = true
      ipcMain.removeListener('game:confirm-download-reply', onReply)
      sender.removeListener('destroyed', onDestroyed)
      resolve(accepted)
    }
    const onReply = (_e, accepted) => finish(!!accepted)
    const onDestroyed = () => finish(false)

    ipcMain.on('game:confirm-download-reply', onReply)
    sender.once('destroyed', onDestroyed)
    safeSend(sender, 'game:confirm-download', payload)
  })
}

ipcMain.handle('game:chooseFolder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: "Choisir le dossier d'installation du jeu",
    properties: ['openDirectory', 'createDirectory']
  })
  if (res.canceled || !res.filePaths.length) return { ok: false }
  store.set('game.installPath', res.filePaths[0])
  // Nouveau dossier choisi : on invalide toute vérification précédente, un nouveau
  // check complet sera nécessaire avant de pouvoir jouer depuis ce dossier.
  store.set('game.installVerified', false)
  return { ok: true, path: res.filePaths[0] }
})

// game:sync effectue toujours le check complet (1491 fichiers et plus) — appelé
// uniquement lors du premier lancement (onboarding) ou via le bouton "Vérifier les
// fichiers" dans les Options, jamais automatiquement à chaque démarrage du launcher.
ipcMain.handle('game:sync', async (event, opts) => {
  if (syncInProgress) return { ok: false, error: 'Synchronisation déjà en cours' }
  if (verifyInProgress) return { ok: false, error: 'Vérification complète en cours : attends sa fin.' }
  const installPath = store.get('game.installPath')
  if (!installPath) return { ok: false, error: "Dossier d'installation non défini" }

  syncInProgress = true
  applyNetSettings()
  try {
    const result = await syncGame(
      installPath,
      (progress) => safeSend(event.sender, 'game:sync-progress', progress),
      (plan) => askDownloadConfirmation(event.sender, plan),
      { strict: !!opts?.strict, force: store.get('verify.strictBad') || [] }
    )
    rememberSignature()
    // Téléchargement refusé : rien n'a été installé, l'état de vérification
    // précédent reste tel quel.
    if (result.cancelled) return { ok: true, ...result }

    store.set('game.installVerified', true)
    // Vérification stricte terminée (ou installation toute neuve, déjà intégralement contrôlée par hash)
    const hadBad = (store.get('verify.strictBad') || []).length > 0
    if (opts?.strict || hadBad || (result.manifestFiles && result.updated >= result.manifestFiles.length)) {
      store.set('verify.strictDone', STRICT_VERIFY_VERSION)
      store.delete('verify.strictBad')
    }
    if (result.version) store.set('game.manifestVersion', result.version)
    if (result.manifestFiles) {
      // On garde l'ancien manifest en "prev" pour que le bouton "Nettoyer" dans
      // Options puisse comparer avant/après et identifier les fichiers retirés.
      const prev = store.get('game.manifestFiles') || []
      store.set('game.prevManifestFiles', prev)
      store.set('game.manifestFiles', result.manifestFiles)
    }
    return { ok: true, ...result }
  } catch (err) {
    return { ok: false, error: err.message }
  } finally {
    syncInProgress = false
  }
})

// ── IPC : lancement du jeu (le joueur saisit ses identifiants dans le client lui-même) ──
let playInProgress = false

ipcMain.handle('game:play', async (event) => {
  if (playInProgress) return { ok: false, error: 'Lancement déjà en cours' }

  const installPath = store.get('game.installPath')
  if (!installPath) return { ok: false, error: "Dossier d'installation non défini" }
  if (syncInProgress) return { ok: false, error: 'Une mise à jour est en cours : attends sa fin avant de lancer le jeu.' }

  playInProgress = true
  try {
    // 0) Jeu déjà ouvert : inutile (et risqué) d'en lancer un second.
    if (await isGameRunning(installPath)) {
      return {
        ok: false,
        error: 'Le jeu est déjà ouvert. Si tu ne le vois pas, ferme « Wow.exe » dans le Gestionnaire des tâches puis clique à nouveau sur Jouer.'
      }
    }

    // 1) Les fichiers sont-ils à jour ? (contrôle rapide, sans lire les contenus). Hors ligne : on laisse jouer.
    try {
      applyNetSettings()
      const q = await quickCheck(installPath, store.get('game.manifestVersion'))
      rememberSignature()
      const pendingFix = (store.get('verify.strictBad') || []).length > 0
      if (!q.upToDate || pendingFix) return { ok: false, needsSync: true }
    } catch (err) {
      console.warn('[play] contrôle de version impossible, lancement sans mise à jour :', err.message)
    }

    // 2) Tous les patchs sont-ils lisibles ? (antivirus, OneDrive, jeu encore en fermeture…) Sinon on dit pourquoi.
    const chk = await checkClientFiles(installPath, {
      launcherBusy: syncInProgress,
      onWait: () => safeSend(event.sender, 'game:play-wait', { message: 'Un fichier du jeu est occupé (antivirus ?), nouvelle tentative…' })
    })
    if (!chk.ok) return { ok: false, error: chk.error, problems: chk.problems }

    // 3) Lancement (la promesse n'aboutit qu'après quelques secondes de vie du processus)
    await launchGame(installPath)

    // Premier lancement de cette version : le launcher reste ouvert et vérifie tout en arrière-plan.
    if (store.get('verify.strictDone') !== STRICT_VERIFY_VERSION) {
      verifyInBackground(installPath, event.sender)
      return { ok: true, verifying: true }
    }
    // Ferme le launcher après le lancement du jeu — WoW tourne en processus indépendant (child.unref()).
    setTimeout(() => mainWindow?.close(), 1000)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err.message }
  } finally {
    playInProgress = false
  }
})

// Vider le cache du jeu (Cache/WDB). Refus avec message clair si le jeu est ouvert ou le cache verrouillé.
ipcMain.handle('game:clearCache', async () => {
  const installPath = store.get('game.installPath')
  if (!installPath) return { ok: false, error: "Dossier d'installation non défini" }
  if (syncInProgress) return { ok: false, error: 'Une mise à jour est en cours : attends sa fin avant de vider le cache.' }
  try {
    return await clearGameCache(installPath)
  } catch (err) {
    return { ok: false, error: `Impossible de vider le cache : ${err.message}` }
  }
})

// Check léger appelé au démarrage si le joueur a déjà une installation vérifiée :
// récupère juste la version du manifest distant (1 requête JSON, quasi instantané),
// sans rien comparer fichier par fichier. Si la version diffère de celle mémorisée
// au dernier sync complet, le renderer sait qu'il doit relancer game:sync (qui,
// grâce au fast-path mtime+taille de diffManifest, ne re-téléchargera que ce qui
// a réellement changé — pas un check complet coûteux).
ipcMain.handle('game:checkVersion', async () => {
  applyNetSettings()
  try {
    const localVersion = store.get('game.manifestVersion')
    const installPath = store.get('game.installPath')
    if (!installPath) {
      const remoteVersion = await fetchManifestVersion()
      return { ok: true, upToDate: localVersion === remoteVersion, remoteVersion, localVersion }
    }
    const q = await quickCheck(installPath, localVersion)
    rememberSignature()
    // Fichiers défectueux repérés par la dernière vérification complète et pas encore corrigés
    if (q.upToDate && (store.get('verify.strictBad') || []).length) {
      return { ok: true, upToDate: false, remoteVersion: q.remoteVersion, localVersion, reason: 'verification' }
    }
    return { ok: true, upToDate: q.upToDate, remoteVersion: q.remoteVersion, localVersion, reason: q.reason, file: q.file }
  } catch (err) {
    return { ok: false, error: err.message }
  }
})

// Retourne les fichiers retirés du manifest depuis le dernier sync.
// Comparaison prevManifestFiles (avant sync) vs manifestFiles (après sync).
// Seuls ces fichiers peuvent être proposés à la suppression — jamais les
// fichiers ajoutés manuellement par le joueur (patches HD, addons custom…).
ipcMain.handle('game:findObsolete', () => {
  const installPath = store.get('game.installPath')
  if (!installPath) return { ok: false, error: "Dossier d'installation non défini" }
  const prev    = store.get('game.prevManifestFiles') || []
  const current = { files: (store.get('game.manifestFiles') || []).map(p => ({ path: p })) }
  const files   = findObsoleteFiles(installPath, prev, current)
  return { ok: true, files }
})

// Supprime les fichiers confirmés par le joueur via la boîte de dialogue dans Options.
ipcMain.handle('game:deleteObsolete', (_e, files) => {
  const installPath = store.get('game.installPath')
  if (!installPath) return { ok: false, error: "Dossier d'installation non défini" }
  if (!Array.isArray(files) || !files.length) return { ok: true, removed: [] }
  const removed = deleteObsoleteFiles(installPath, files)
  return { ok: true, removed }
})

// Rapport de diagnostic (texte) que le joueur copie et envoie au support
ipcMain.handle('game:diagnostic', async () => {
  try {
    return { ok: true, text: await buildDiagnostic({
      appVersion: app.getVersion(),
      installPath: store.get('game.installPath'),
      manifestVersion: store.get('game.manifestVersion'),
      installVerified: store.get('game.installVerified'),
      sigRequired: !!store.get('manifest.sigRequired'),
      legacyCleanup: store.get('cleanup.legacy') || 'pas encore fait',
      legacyRemoved: store.get('cleanup.legacyRemoved') || [],
      speedLimit: Number(store.get('game.speedLimit')) || 0
    }) }
  } catch (err) {
    return { ok: false, error: err.message }
  }
})

// Ouvre le dossier de logs du launcher dans l'explorateur Windows.
// Utile pour récupérer des infos de debug chez un joueur sans avoir à lui
// expliquer comment naviguer dans %AppData%.
ipcMain.handle('game:openLogs', () => {
  const logDir = app.getPath('logs')
  fs.mkdirSync(logDir, { recursive: true })
  shell.openPath(logDir)
})

// ── Auto-update du launcher (GitHub Releases privé) ──
let updater = null

ipcMain.handle('update:check', async () => {
  if (!updater) return { ok: false, error: 'Auto-update indisponible' }
  return updater.checkNow()
})

ipcMain.handle('update:install', () => {
  updater?.quitAndInstall()
})

// Nettoyage unique des anciens patchs (une seule fois par version, voir config.LEGACY_PATCHES). Si le jeu est
// lancé ou le serveur injoignable, on réessaie au prochain démarrage du launcher.
async function runLegacyCleanupOnce() {
  try {
    const installPath = store.get('game.installPath')
    if (!installPath || store.get('cleanup.legacy') === config.LEGACY_CLEANUP_ID) return
    applyNetSettings()
    const r = await legacyCleanup(installPath)
    if (r.removed.length) {
      console.log(`[cleanup] anciens patchs supprimés : ${r.removed.join(', ')}`)
      store.set('cleanup.legacyRemoved', [...(store.get('cleanup.legacyRemoved') || []), ...r.removed])
    }
    if (r.done) store.set('cleanup.legacy', config.LEGACY_CLEANUP_ID)
    else if (r.reason) console.log(`[cleanup] reporté (${r.reason})`)
  } catch (err) {
    console.warn('[cleanup] échec :', err.message)
  }
}

app.whenReady().then(() => {
  setupLogging()
  createWindow()
  runLegacyCleanupOnce()
  updater = setupAutoUpdate(
    (channel, payload) => safeSend(mainWindow?.webContents, channel, payload),
    // Tant qu'une synchro du jeu tourne, on ne redémarre pas le launcher pour
    // installer sa propre mise à jour : ça tuait la fenêtre en plein download.
    () => syncInProgress
  )
  // Vérifie une update au démarrage, sans bloquer l'affichage de la fenêtre
  updater.checkNow?.()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
