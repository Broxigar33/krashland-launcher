import path from 'path'
import fs from 'fs'
import { spawn } from 'child_process'

/**
 * Lance le client WoW (Wow.exe). Le joueur saisit ses identifiants directement
 * dans l'écran de connexion du client — le launcher ne gère aucune notion de compte.
 *
 * La promesse ne se résout qu'après QUELQUES SECONDES de vie du processus : si le jeu est bloqué (antivirus,
 * droits), ne démarre pas ou se ferme aussitôt, le joueur reçoit un message clair au lieu d'un launcher
 * qui se ferme sans rien dire.
 */

const ALIVE_AFTER_MS = 4000

function resolveExecutable(installPath) {
  return path.join(installPath, 'Wow.exe')
}

function friendlyError(err, exePath) {
  const code = err?.code
  if (code === 'ENOENT') return `Wow.exe est introuvable (${exePath}). Relance la vérification des fichiers dans Options.`
  if (process.platform !== 'win32') {
    return "Wow.exe est un programme Windows : sur Linux ou Mac il faut le lancer avec Wine, Proton ou CrossOver. " +
      'Les fichiers du jeu sont bien à jour dans le dossier choisi.'
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'UNKNOWN' || code === 'EBUSY') {
    return 'Windows ou ton antivirus a bloqué le lancement de Wow.exe. Ajoute le dossier du jeu aux exclusions de ton antivirus (Windows Defender compris), puis réessaie.'
  }
  return `Impossible de lancer le jeu : ${err?.message || code || 'erreur inconnue'}`
}

export function launchGame(installPath) {
  const exePath = resolveExecutable(installPath)

  // Vérification immédiate plutôt que de laisser échouer spawn silencieusement.
  if (!fs.existsSync(exePath)) {
    return Promise.reject(new Error(friendlyError({ code: 'ENOENT' }, exePath)))
  }

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      err ? reject(err) : resolve()
    }

    let child
    try {
      child = spawn(exePath, [], { cwd: installPath, detached: true, stdio: 'ignore' })
    } catch (err) {
      return reject(new Error(friendlyError(err, exePath)))
    }

    // spawn() est asynchrone : une erreur (ENOENT, permission refusée, antivirus) arrive via 'error'.
    child.on('error', (err) => {
      console.error('[gameLauncher] Erreur de lancement du processus jeu :', err.message)
      finish(new Error(friendlyError(err, exePath)))
    })

    // Fermeture quasi immédiate du jeu : plantage au démarrage, fichier manquant ou corrompu…
    child.on('exit', (code, signal) => {
      console.error(`[gameLauncher] Le jeu s'est arrêté après moins de ${ALIVE_AFTER_MS / 1000}s (code=${code}, signal=${signal})`)
      if (code === 0) return finish()
      finish(new Error(
        `Le jeu s'est fermé aussitôt après son lancement (code ${code ?? signal}). ` +
        "Va dans Options > « Copier le diagnostic » et envoie-le sur le Discord pour qu'on regarde."
      ))
    })

    const timer = setTimeout(() => {
      child.unref()
      finish()
    }, ALIVE_AFTER_MS)
  })
}
