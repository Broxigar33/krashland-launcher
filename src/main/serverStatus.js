// État du serveur de jeu, testé depuis l'ordinateur du joueur : connexion TCP au serveur de jeu (le port que
// le client WoW utilise vraiment). Un site qui répond ne prouve pas que le serveur de jeu tourne.
import net from 'net'
import config from './config.js'

export function checkGameServer(host, port, timeout = 3500) {
  const h = (typeof host === 'string' && /^[\w.-]+$/.test(host)) ? host : config.GAME_HOST
  const p = Number.isInteger(port) && port > 0 && port < 65536 ? port : config.GAME_PORT
  return new Promise((resolve) => {
    const sock = net.connect({ host: h, port: p })
    const done = (ok) => { sock.destroy(); resolve(ok) }
    sock.setTimeout(timeout, () => done(false))
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
  })
}
