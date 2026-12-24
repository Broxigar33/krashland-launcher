<template>
  <OnboardingView v-if="gameStatus === 'onboarding'" :resume-path="installPath" @done="onOnboardingDone" />

  <div v-else class="main-view">

    <!-- SIDEBAR -->
    <aside class="sidebar">
      <nav class="side-nav">
        <a class="side-link" :class="{ active: tab === 'videos' }" @click="openVideos">▶️ Vidéos</a>
        <a class="side-link" :class="{ active: tab === 'news' }" @click="tab = 'news'">📰 Actualités</a>
        <a class="side-link" :class="{ active: tab === 'settings' }" @click="tab = 'settings'">⚙️ Options</a>
      </nav>

      <div class="server-block">
        <div class="server-status">
          <span class="server-dot" :class="serverDotClass" />
          <span class="server-text">{{ serverStatusText }}</span>
        </div>
      </div>

      <div class="side-links">
        <a class="ext-link" @click="openExternal(websiteUrl)">🌐 Site web</a>
        <a class="ext-link" @click="openExternal(discordUrl)">💬 Discord</a>
        <a class="ext-link" @click="openExternal(voteUrl)">🗳️ Voter</a>
        <a v-if="youtubeUrl" class="ext-link" @click="openExternal(youtubeUrl)">▶️ YouTube</a>
        <a v-if="instagramUrl" class="ext-link" @click="openExternal(instagramUrl)">📷 Instagram</a>
        <a v-if="facebookUrl" class="ext-link" @click="openExternal(facebookUrl)">👍 Facebook</a>
        <a v-if="twitchUrl" class="ext-link" @click="openExternal(twitchUrl)">🎮 Twitch</a>
        <a v-if="tiktokUrl" class="ext-link" @click="openExternal(tiktokUrl)">🎵 TikTok</a>
      </div>
    </aside>

    <!-- CONTENU -->
    <section class="content">

      <div v-if="tab === 'news'" class="news-tab">
        <h2 class="content-title glow-gold">Dernières nouvelles</h2>
        <div class="divider-ornament" />
        <div v-if="newsLoading" class="state-msg">Chargement...</div>
        <div v-else-if="newsError" class="state-msg state-error">Erreur de chargement : {{ newsError }}</div>
        <div v-else-if="!news.length" class="state-msg">Aucune actualité pour le moment.</div>
        <div v-else class="news-list">
          <article
            v-for="n in news"
            :key="n.id"
            class="news-item card"
            role="link"
            tabindex="0"
            @click="openExternal(`${websiteUrl}/news/${n.id}`)"
            @keydown.enter="openExternal(`${websiteUrl}/news/${n.id}`)"
          >
            <div class="news-item-head">
              <span class="cat-badge badge" :class="`cat-${n.category}`">{{ n.category }}</span>
              <span class="news-date">{{ formatDate(n.created_at) }}</span>
            </div>
            <h3>{{ n.title }}</h3>
            <p>{{ excerpt(n.content) }}</p>
            <span class="news-read-more">Lire sur le site →</span>
          </article>
        </div>
      </div>

      <div v-else-if="tab === 'videos'" class="videos-tab">
        <h2 class="content-title glow-gold">Vidéos Krashland</h2>
        <div class="divider-ornament" />
        <div v-if="videosLoading" class="state-msg">Chargement...</div>
        <div v-else-if="videosError" class="state-msg state-error">
          Impossible de charger les vidéos ({{ videosError }}).
          <button class="btn btn-outline btn-recheck" style="margin-top:.75rem" @click="openExternal(youtubeUrl)">Ouvrir la chaîne YouTube</button>
          <button class="btn btn-outline btn-recheck" style="margin-top:.5rem" @click="loadVideos(true)">Réessayer</button>
        </div>
        <div v-else-if="!videos.length" class="state-msg">Aucune vidéo pour le moment.</div>
        <template v-else>
          <div class="video-grid">
            <article
              v-for="v in videos"
              :key="v.id"
              class="video-item card"
              role="link"
              tabindex="0"
              @click="openExternal(v.url)"
              @keydown.enter="openExternal(v.url)"
            >
              <div class="video-thumb">
                <img :src="v.thumb" :alt="v.title" loading="lazy" />
                <span class="video-play">▶</span>
              </div>
              <h3>{{ v.title }}</h3>
              <span class="news-date">{{ formatDate(v.published) }}</span>
            </article>
          </div>
          <button class="btn btn-outline btn-recheck" style="margin-top:1rem" @click="openExternal(youtubeUrl)">
            ▶️ Toutes les vidéos sur YouTube
          </button>
        </template>
      </div>

      <div v-else-if="tab === 'settings'" class="settings-tab">
        <h2 class="content-title glow-gold">Options</h2>
        <div class="divider-ornament" />
        <label class="field">
          <span>Dossier d'installation du jeu</span>
          <div class="path-row">
            <input class="input" :value="installPath || 'Non défini'" readonly />
            <button class="btn btn-outline" @click="chooseFolder">Choisir...</button>
          </div>
        </label>
        <button v-if="installPath" class="btn btn-outline btn-recheck" @click="runSync">
          🔄 Vérifier à nouveau les fichiers
        </button>
        <div v-if="obsoleteFiles.length" class="obsolete-section">
          <p class="obsolete-notice">
            {{ obsoleteFiles.length }} fichier{{ obsoleteFiles.length > 1 ? 's' : '' }} retiré{{ obsoleteFiles.length > 1 ? 's' : '' }} du serveur détecté{{ obsoleteFiles.length > 1 ? 's' : '' }} :
          </p>
          <ul class="obsolete-list">
            <li v-for="f in obsoleteFiles" :key="f">{{ f }}</li>
          </ul>
          <button class="btn btn-outline btn-danger" @click="deleteObsolete">
            🗑️ Supprimer ces fichiers
          </button>
        </div>
        <button v-if="installPath && !obsoleteFiles.length" class="btn btn-outline btn-recheck" @click="checkObsolete" style="margin-top:.5rem">
          🔍 Rechercher des fichiers obsolètes
        </button>
        <label class="field" style="margin-top:1rem">
          <span>Limite de vitesse de téléchargement</span>
          <select class="input" v-model.number="speedLimit" @change="saveSpeedLimit">
            <option :value="0">Illimitée</option>
            <option v-for="n in [1, 2, 5, 10, 20, 50]" :key="n" :value="n">{{ n }} Mo/s</option>
          </select>
        </label>
        <button v-if="installPath" class="btn btn-outline btn-recheck" @click="clearCache" :disabled="cacheBusy" style="margin-top:.5rem">
          {{ cacheBusy ? 'Nettoyage…' : '🧹 Vider le cache du jeu' }}
        </button>
        <div v-if="cacheMsg" :class="['cache-msg', cacheOk ? 'cache-ok' : 'cache-ko']">{{ cacheMsg }}</div>
        <button class="btn btn-outline btn-recheck" @click="copyDiagnostic" style="margin-top:.5rem">
          {{ diagnosticMsg || '🩺 Copier le diagnostic (en cas de problème)' }}
        </button>
        <button class="btn btn-outline btn-recheck" @click="openLogs" style="margin-top:.5rem">
          📁 Voir les logs
        </button>
      </div>

    </section>

    <!-- BARRE JOUER -->
    <footer class="play-bar">
      <div class="play-status-col">
        <div class="play-status">
          <span class="status-dot" :class="statusClass" />
          {{ statusLabel }}
        </div>
        <div v-if="launchError" class="launch-error">{{ launchError }}</div>
        <div v-if="verify" class="verify-box">
          <template v-if="verify.phase === 'running'">
            🔍 Vérification complète des fichiers en arrière-plan ({{ verify.checked }}/{{ verify.total }}<template v-if="verify.etaSeconds"> — environ {{ Math.max(1, Math.round(verify.etaSeconds / 60)) }} min</template>).
            Tu peux jouer : le launcher se fermera ensuite.
          </template>
          <template v-else-if="verify.phase === 'ok'">
            ✅ Tous les fichiers du jeu sont intacts. Le launcher va se fermer.
            <span v-if="verify.unverified">({{ verify.unverified }} très gros patch{{ verify.unverified > 1 ? 's' : '' }} contrôlé{{ verify.unverified > 1 ? 's' : '' }} sur leur taille seulement : le serveur ne fournit pas leur empreinte.)</span>
          </template>
          <template v-else-if="verify.phase === 'problem'">
            ⚠ {{ verify.count }} fichier{{ verify.count > 1 ? 's' : '' }} du jeu {{ verify.count > 1 ? 'sont' : 'est' }} abîmé{{ verify.count > 1 ? 's' : '' }} ou périmé{{ verify.count > 1 ? 's' : '' }}
            ({{ formatSize(verify.totalBytes) }} à retélécharger) : {{ verify.files.join(', ') }}{{ verify.count > verify.files.length ? '…' : '' }}.
            Les corrections s'installeront dès que tu fermes le jeu.
            <button class="btn btn-gold verify-btn" :disabled="gameStatus !== 'ready'" @click="fixProblems">Télécharger les corrections</button>
          </template>
          <template v-else-if="verify.phase === 'fixed'">✅ Corrections installées. Relance le jeu pour en profiter.</template>
          <template v-else-if="verify.phase === 'error'">Vérification interrompue ({{ verify.error }}). Elle sera refaite au prochain lancement.</template>
        </div>
        <div v-if="gameStatus === 'downloading'" class="progress-track">
          <div class="progress-fill" :style="{ width: progressPercent + '%' }" />
        </div>
      </div>
      <div class="play-actions">
        <button v-if="gameStatus === 'confirm'" class="btn btn-outline btn-later" @click="declineDownload">
          Plus tard
        </button>
        <button class="btn btn-gold btn-play" :disabled="playDisabled" @click="play">
          {{ playLabel }}
        </button>
      </div>
    </footer>

  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import OnboardingView from './OnboardingView.vue'

const tab = ref('videos')
const news = ref([])
const newsLoading = ref(false)
const newsError = ref('')
const installPath = ref('')
const syncError = ref('')
const launchError = ref('')
const gameLaunched = ref(false)
// Vérification complète en arrière-plan (premier lancement de cette version) : null | {phase, ...}
const verify = ref(null)
// Résolue dynamiquement via IPC (config:get) — reflète KRASH_API_URL côté main
// process, donc reste cohérente avec le reste du launcher (auth, sync, play)
// même en test local (sinon le fetch news tapait toujours krashland.fr en prod).
const apiBaseUrl = ref('')

// État du jeu : onboarding | no-path | checking | downloading | finalizing | ready | launching | error
const gameStatus = ref('onboarding')
const downloadedBytes = ref(0)
const totalBytes = ref(0)
const checkedCount = ref(0)
const checkedTotal = ref(0)
const finalizingFile = ref('')
const finalizingDone = ref(0)
const finalizingTotal = ref(0)
const obsoleteFiles = ref([])
const etaSeconds = ref(null)
const serverOnline = ref(null) // null = chargement, true = en ligne, false = hors ligne
const plan = ref({ totalBytes: 0, fileCount: 0 })

let removeProgressListener = null
let removeConfirmListener = null
let contentUpdateInterval = null
let serverPollInterval = null
let removeVerifyListener = null
let removePlayWaitListener = null

const SERVER_POLL_INTERVAL_MS = 60 * 1000

// Intervalle du check auto de contenu (manifest jeu) tant que le launcher reste ouvert.
const CONTENT_UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000

// Résolus dynamiquement via config:get (même appel IPC que apiBaseUrl)
const websiteUrl = ref('')
const discordUrl = ref('')
const voteUrl = ref('')
const instagramUrl = ref('')
const facebookUrl = ref('')
const twitchUrl = ref('')
const tiktokUrl = ref('')
const youtubeUrl = ref('https://www.youtube.com/@Krashland')

// Rubrique Vidéos (flux YouTube de la chaîne, lu par le process main)
const videos = ref([])
const videosLoading = ref(false)
const videosError = ref('')
let videosLoaded = false
async function loadVideos(force = false) {
  videosLoading.value = true
  videosError.value = ''
  try {
    const res = await window.krash.youtube.list(force)
    if (!res.ok) throw new Error(res.error || 'Erreur')
    videos.value = res.videos
    videosLoaded = true
  } catch (e) {
    videosError.value = e.message || 'Erreur'
  } finally {
    videosLoading.value = false
  }
}
function openVideos() {
  tab.value = 'videos'
  if (!videosLoaded && !videosLoading.value) loadVideos()
}

const progressPercent = computed(() => {
  if (!totalBytes.value) return 0
  return Math.min(100, Math.max(0, Math.round((downloadedBytes.value / totalBytes.value) * 100)))
})

function formatEta(sec) {
  if (sec === null || sec === undefined || sec < 10 || !isFinite(sec)) return null
  if (sec < 60) return `~${Math.round(sec)}s`
  return `~${Math.round(sec / 60)} min`
}
const etaLabel = computed(() => formatEta(etaSeconds.value))

const serverDotClass = computed(() => {
  if (serverOnline.value === null) return 'dot-grey'
  return serverOnline.value ? 'dot-green' : 'dot-red'
})
const serverStatusText = computed(() => {
  if (serverOnline.value === null) return 'Serveur...'
  if (!serverOnline.value) return 'Serveur hors ligne'
  return 'Serveur en ligne'
})

const statusClass = computed(() => ({
  'dot-green': gameStatus.value === 'ready',
  'dot-gold': ['downloading', 'finalizing', 'checking', 'launching', 'suspending-cloud-sync', 'paused-game', 'confirm', 'pending-download'].includes(gameStatus.value),
  'dot-red': ['error', 'no-path'].includes(gameStatus.value)
}))
const statusLabel = computed(() => {
  if (gameStatus.value === 'checking' && checkedTotal.value) {
    const eta = etaLabel.value ? ` — ${etaLabel.value}` : ''
    return `Vérification (${checkedCount.value}/${checkedTotal.value})${eta}`
  }
  if (gameStatus.value === 'finalizing') {
    const suffix = finalizingTotal.value > 1
      ? ` (${finalizingDone.value + 1}/${finalizingTotal.value})`
      : ''
    return `Écriture : ${finalizingFile.value}${suffix}`
  }
  if (gameStatus.value === 'downloading') {
    const mb = (downloadedBytes.value / 1024 / 1024).toFixed(0)
    const totalMb = (totalBytes.value / 1024 / 1024).toFixed(0)
    const eta = etaLabel.value ? ` — ${etaLabel.value}` : ''
    return `Téléchargement... ${mb} / ${totalMb} Mo (${progressPercent.value}%)${eta}`
  }
  if (gameStatus.value === 'confirm' || gameStatus.value === 'pending-download') {
    const files = `${plan.value.fileCount} fichier${plan.value.fileCount > 1 ? 's' : ''}`
    return `Mise à jour disponible : ${formatSize(plan.value.totalBytes)} (${files})`
  }
  return {
    'no-path': "Choisis un dossier d'installation dans Options",
    'suspending-cloud-sync': 'Pause synchronisation cloud...',
    'paused-game': 'Mise à jour en pause : ferme le jeu pour qu\'elle se termine',
    checking: 'Vérification des fichiers...',
    ready: 'Prêt à jouer',
    launching: 'Lancement du jeu...',
    error: syncError.value || 'Erreur de synchronisation'
  }[gameStatus.value] || ''
})
const playDisabled = computed(() => (gameLaunched.value && gameStatus.value === 'ready') || !['ready', 'error', 'confirm', 'pending-download'].includes(gameStatus.value))
const playLabel = computed(() => {
  if (gameStatus.value === 'launching') return 'Lancement...'
  if (gameStatus.value === 'error') return 'RÉESSAYER'
  if (gameStatus.value === 'confirm' || gameStatus.value === 'pending-download') return 'TÉLÉCHARGER'
  return gameStatus.value === 'ready' ? 'JOUER' : '...'
})

function formatSize(bytes) {
  const go = bytes / 1073741824
  if (go >= 1) return `${go.toFixed(1).replace('.', ',')} Go`
  return `${Math.round(bytes / 1048576)} Mo`
}

function acceptDownload() {
  gameStatus.value = 'downloading'
  window.krash.game.replyConfirmDownload(true)
}

function declineDownload() {
  window.krash.game.replyConfirmDownload(false)
}

function openExternal(url) { window.open(url, '_blank') }
// Corrige les fichiers repérés par la vérification complète : téléchargement tout de suite, installation à la
// fermeture du jeu (le launcher attend, voir applyStaged côté main).
async function fixProblems() {
  verify.value = null
  const res = await runSync()
  if (res?.ok && !res.cancelled) verify.value = { phase: 'fixed' }
}
function openLogs() { window.krash.game.openLogs() }

const speedLimit = ref(0)
const diagnosticMsg = ref('')
const cacheBusy = ref(false)
const cacheMsg = ref('')
const cacheOk = ref(false)
// Vide le cache du client (objets/créatures mémorisés). Le message dit clairement pourquoi si c'est impossible (jeu ouvert…)
async function clearCache() {
  cacheBusy.value = true
  cacheMsg.value = ''
  try {
    const res = await window.krash.game.clearCache()
    cacheOk.value = !!res?.ok
    if (res?.ok) {
      cacheMsg.value = res.freedBytes ? `✅ ${res.message} (${formatSize(res.freedBytes)} libérés)` : `✅ ${res.message}`
    } else {
      cacheMsg.value = '❌ ' + (res?.error || 'Impossible de vider le cache.')
    }
  } catch (err) {
    cacheOk.value = false
    cacheMsg.value = '❌ Impossible de vider le cache : ' + err.message
  } finally {
    cacheBusy.value = false
  }
}
async function saveSpeedLimit() {
  await window.krash.store.set('game.speedLimit', Number(speedLimit.value) || 0)
}
// Rapport à coller sur le Discord : versions, patchs présents, état du serveur… (aucune donnée personnelle)
async function copyDiagnostic() {
  diagnosticMsg.value = 'Analyse en cours…'
  const res = await window.krash.game.diagnostic()
  if (!res.ok) { diagnosticMsg.value = '❌ ' + (res.error || 'Diagnostic impossible'); return setTimeout(() => (diagnosticMsg.value = ''), 4000) }
  try {
    await navigator.clipboard.writeText(res.text)
    diagnosticMsg.value = '✅ Diagnostic copié : colle-le sur le Discord'
  } catch {
    diagnosticMsg.value = '❌ Copie impossible'
  }
  setTimeout(() => (diagnosticMsg.value = ''), 5000)
}

async function fetchServerStats() {
  // Source de vérité : connexion directe au serveur de jeu depuis cet ordinateur. Le site (/status) ne sert
  // qu'à donner l'adresse et le port du royaume, ou de repli si le test direct est impossible.
  let host, port, siteOnline = null
  try {
    const res = await fetch(`${apiBaseUrl.value}/status`)
    if (res.ok) {
      const j = await res.json()
      siteOnline = !!j.online
      host = j.host
      port = Number(j.port) || undefined
    }
  } catch {}
  try {
    serverOnline.value = !!(await window.krash.server.check(host, port))
  } catch {
    serverOnline.value = siteOnline === true
  }
}

function formatDate(d) {
  return new Date(d).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' })
}
function excerpt(content) {
  const plain = content.replace(/[#*>`_-]/g, '').trim()
  return plain.length > 140 ? plain.slice(0, 140) + '…' : plain
}

async function chooseFolder() {
  const res = await window.krash.game.chooseFolder()
  if (res.ok) {
    installPath.value = res.path
    runSync()
  }
}

async function checkObsolete() {
  const res = await window.krash.game.findObsolete()
  if (res.ok) obsoleteFiles.value = res.files
}

async function deleteObsolete() {
  if (!obsoleteFiles.value.length) return
  const res = await window.krash.game.deleteObsolete(obsoleteFiles.value)
  if (res.ok) obsoleteFiles.value = []
}

// Check complet (potentiellement des centaines/milliers de fichiers) — appelé
// uniquement depuis l'onboarding ou via le bouton "Vérifier les fichiers" dans
// Options, jamais automatiquement à chaque ouverture du launcher (trop lent pour
// les joueurs avec un disque/PC modeste : on fait confiance à l'état déjà vérifié).
async function runSync(opts) {
  if (!installPath.value) {
    gameStatus.value = 'no-path'
    return
  }
  syncError.value = ''
  gameStatus.value = 'checking'
  downloadedBytes.value = 0
  totalBytes.value = 0

  const res = await window.krash.game.sync(opts)
  if (res.cancelled) {
    // Le joueur a repoussé le téléchargement : on garde le volume à l'écran et
    // le bouton reste sur TÉLÉCHARGER, il décidera quand il voudra.
    gameStatus.value = 'pending-download'
  } else if (res.ok) {
    gameStatus.value = 'ready'
  } else {
    gameStatus.value = 'error'
    syncError.value = res.error || 'Erreur inconnue'
  }
  return res
}

function onOnboardingDone() {
  gameStatus.value = 'ready'
}

async function play() {
  if (gameStatus.value === 'confirm') {
    acceptDownload()
    return
  }
  if (gameStatus.value === 'error' || gameStatus.value === 'pending-download') {
    await runSync()
    return
  }
  syncError.value = ''
  launchError.value = ''
  gameStatus.value = 'launching'

  const res = await window.krash.game.play()

  gameStatus.value = 'ready'
  // Fichiers à mettre à jour avant de jouer : on lance la synchro au lieu du jeu
  if (!res.ok && res.needsSync) { await runSync(); return }
  // Jeu lancé et vérification complète en arrière-plan : le launcher reste ouvert (et le bouton Jouer bloqué
  // pour ne pas lancer un second jeu)
  if (res.ok) launchError.value = ''
  if (res.ok && res.verifying) gameLaunched.value = true
  // Échec de démarrage du jeu : on reste prêt à rejouer (pas de nouvelle synchro) et on explique pourquoi
  if (!res.ok) launchError.value = res.error || 'Le jeu ne s\'est pas lancé'
}

onMounted(async () => {
  speedLimit.value = Number(await window.krash.store.get('game.speedLimit')) || 0
  const cfg = await window.krash.config.get()
  apiBaseUrl.value = cfg.apiBaseUrl
  websiteUrl.value = cfg.websiteUrl
  discordUrl.value = cfg.discordUrl
  voteUrl.value = cfg.voteUrl
  if (cfg.youtubeUrl) youtubeUrl.value = cfg.youtubeUrl
  instagramUrl.value = cfg.instagramUrl || ''
  facebookUrl.value = cfg.facebookUrl || ''
  twitchUrl.value = cfg.twitchUrl || ''
  tiktokUrl.value = cfg.tiktokUrl || ''

  // Rubrique par défaut : les vidéos YouTube
  loadVideos()

  // Démarrage du polling statut serveur (après résolution de apiBaseUrl)
  fetchServerStats()
  serverPollInterval = setInterval(fetchServerStats, SERVER_POLL_INTERVAL_MS)

  newsLoading.value = true
  try {
    // Endpoint public déjà existant côté site (admin_news)
    const res = await fetch(`${apiBaseUrl.value}/admin/news/public`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    news.value = await res.json()
  } catch (e) {
    console.error('[MainView] échec chargement news :', e)
    newsError.value = e.message || 'Erreur de chargement'
    news.value = []
  } finally {
    newsLoading.value = false
  }

  removeProgressListener = window.krash.game.onSyncProgress((progress) => {
    if (progress.phase === 'suspending-cloud-sync') {
      gameStatus.value = 'suspending-cloud-sync'
      etaSeconds.value = null
    } else if (progress.phase === 'checking') {
      gameStatus.value = 'checking'
      checkedCount.value = progress.checked
      checkedTotal.value = progress.total
      etaSeconds.value = progress.etaSeconds ?? null
    } else if (progress.phase === 'downloading') {
      gameStatus.value = 'downloading'
      downloadedBytes.value = progress.downloadedBytes
      totalBytes.value = progress.totalBytes
      etaSeconds.value = progress.etaSeconds ?? null
    } else if (progress.phase === 'paused-game-running') {
      gameStatus.value = 'paused-game'
      etaSeconds.value = null
    } else if (progress.phase === 'finalizing') {
      gameStatus.value = 'finalizing'
      finalizingFile.value = progress.currentFile || ''
      finalizingDone.value = progress.filesDone ?? 0
      finalizingTotal.value = progress.filesTotal ?? 1
      etaSeconds.value = null
    }
  })

  removeVerifyListener = window.krash.game.onVerifyStatus((st) => { verify.value = st })
  removePlayWaitListener = window.krash.game.onPlayWait((i) => { launchError.value = '⏳ ' + (i?.message || 'Un fichier du jeu est occupé, nouvelle tentative…') })

  removeConfirmListener = window.krash.game.onConfirmDownload((p) => {
    plan.value = p
    // Pendant l'onboarding, c'est OnboardingView qui affiche la confirmation :
    // changer gameStatus ici le démonterait en plein milieu.
    if (gameStatus.value === 'onboarding') return
    gameStatus.value = 'confirm'
  })

  installPath.value = await window.krash.store.get('game.installPath') || ''
  const installVerified = await window.krash.store.get('game.installVerified')

  if (installPath.value && installVerified) {
    // Déjà vérifié lors d'un lancement précédent : on saute le check complet,
    // zéro lecture disque, direct prêt à jouer.
    gameStatus.value = 'ready'
    // Check léger en arrière-plan (une seule requête JSON, pas de lecture disque) :
    // si le manifest distant a changé de version depuis le dernier sync complet,
    // on relance automatiquement runSync(), qui grâce au fast-path mtime+taille
    // de diffManifest ne télécharge que les fichiers réellement nouveaux/modifiés.
    checkForContentUpdate()
    // Puis on répète ce check léger périodiquement tant que le launcher reste
    // ouvert, pour détecter une mise à jour de contenu sans devoir relancer l'app.
    contentUpdateInterval = setInterval(checkForContentUpdate, CONTENT_UPDATE_CHECK_INTERVAL_MS)
  } else {
    // Pas encore de dossier, ou dossier jamais vérifié avec succès : onboarding.
    gameStatus.value = 'onboarding'
  }
})

async function checkForContentUpdate() {
  // On ne déclenche pas un nouveau check si une synchro ou un lancement est déjà
  // en cours (évite de couper un téléchargement ou de doubler un sync).
  if (!['ready', 'error'].includes(gameStatus.value)) return

  try {
    const res = await window.krash.game.checkVersion()
    if (res.ok && !res.upToDate) {
      await runSync()
    }
  } catch (e) {
    console.error('[MainView] échec du check de version manifest :', e)
  }
}

onUnmounted(() => {
  removeVerifyListener?.()
  removePlayWaitListener?.()
  removeProgressListener?.()
  removeConfirmListener?.()
  if (contentUpdateInterval) clearInterval(contentUpdateInterval)
  if (serverPollInterval) clearInterval(serverPollInterval)
})
</script>

<style scoped>
.main-view { flex: 1; display: flex; flex-direction: column; overflow: hidden; }

/* Layout sidebar + content en grid sur le corps, footer pleine largeur en bas */
.main-view { display: grid; grid-template-rows: 1fr auto; grid-template-columns: 1fr; }
.main-view > .sidebar { grid-row: 1; }

.main-view {
  display: grid;
  grid-template-columns: 220px 1fr;
  grid-template-rows: 1fr auto;
}
.sidebar { grid-column: 1; grid-row: 1; }
.content { grid-column: 2; grid-row: 1; overflow-y: auto; }
.play-bar { grid-column: 1 / -1; grid-row: 2; }

.sidebar {
  background: linear-gradient(180deg, var(--bg-deep), var(--bg-void));
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  padding: 1rem .85rem;
}
.side-nav { display: flex; flex-direction: column; gap: .25rem; }
.side-link {
  padding: .55rem .7rem;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  font-size: .82rem;
  cursor: pointer;
  border-left: 2px solid transparent;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}
.side-link:hover { background: var(--bg-card-hover); color: var(--text); }
.side-link.active { background: var(--bg-card-hover); color: var(--gold); border-left-color: var(--gold); }

.side-links { margin-top: auto; display: flex; flex-direction: column; gap: .15rem; border-top: 1px solid var(--border); padding-top: .75rem; }
.ext-link { padding: .45rem .65rem; font-size: .76rem; color: var(--text-muted); cursor: pointer; transition: color var(--transition); }
.ext-link:hover { color: var(--gold-light); }

.content { padding: 1.5rem 1.75rem; }
.content-title { font-family: var(--font-display); font-size: 1.15rem; font-weight: 700; color: var(--gold); margin-bottom: .75rem; }
.content .divider-ornament { margin: 0 0 1.25rem; width: auto; }
.content .divider-ornament::before { width: 32px; }
.content .divider-ornament::after { display: none; }

.state-msg { color: var(--text-muted); font-size: .85rem; }
.state-error { color: #cc6d6d; }

.news-list { display: flex; flex-direction: column; gap: 1rem; }
.video-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 1rem; }
.video-item { padding: .6rem; cursor: pointer; display: flex; flex-direction: column; gap: .45rem; }
.video-item:hover { transform: translateY(-1px); border-color: var(--gold-dim, var(--border-bright)); }
.video-item:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--gold-glow); }
.video-item h3 { font-size: .85rem; line-height: 1.25; margin: 0; }
.video-thumb { position: relative; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 4px; background: #000; }
.video-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.video-play { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 1.6rem; color: #fff; text-shadow: 0 0 8px #000; opacity: .85; }
.news-item { padding: 1rem 1.15rem; cursor: pointer; }
.news-item:hover { transform: translateY(-1px); border-color: var(--gold-dim, var(--border-bright)); }
.news-item:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--gold-glow); }
.news-item-head { display: flex; align-items: center; gap: .6rem; margin-bottom: .5rem; }
.cat-badge { font-size: .65rem; }
.news-date { font-size: .7rem; color: var(--text-dim); }
.news-item h3 { font-family: var(--font-display); font-size: .92rem; color: var(--text); margin-bottom: .4rem; }
.news-item p { font-size: .8rem; color: var(--text-muted); line-height: 1.6; }
.news-read-more {
  display: inline-block;
  margin-top: .6rem;
  font-size: .72rem;
  font-weight: 600;
  letter-spacing: .03em;
  color: var(--gold);
  opacity: 0;
  transform: translateX(-4px);
  transition: opacity var(--transition), transform var(--transition);
}
.news-item:hover .news-read-more,
.news-item:focus-visible .news-read-more { opacity: 1; transform: translateX(0); }

.field { display: flex; flex-direction: column; gap: .4rem; font-size: .8rem; color: var(--text-muted); }
.path-row { display: flex; gap: .5rem; }
.path-row .input { flex: 1; font-size: .8rem; }
select.input { width: 100%; padding: .5rem .6rem; background: rgba(0,0,0,.35); color: var(--text); border: 1px solid var(--border); border-radius: var(--radius); font-size: .8rem; }
.path-row .btn { font-size: .78rem; padding: .5rem .9rem; letter-spacing: 0; text-transform: none; }
.btn-recheck { margin-top: 1.25rem; font-size: .78rem; padding: .55rem 1rem; letter-spacing: 0; text-transform: none; }
.btn-danger { color: #cc6d6d; border-color: #cc6d6d44; }
.btn-danger:hover { background: #cc6d6d22; color: #e08080; }
.verify-box { margin-top: .5rem; max-width: 560px; font-size: .78rem; line-height: 1.4; color: var(--text-muted); }
.verify-btn { display: block; margin-top: .4rem; padding: .35rem .9rem; font-size: .78rem; }
.cache-msg { margin-top: .4rem; max-width: 520px; font-size: .78rem; line-height: 1.35; }
.cache-ok { color: #8fd18f; }
.cache-ko { color: #e08a8a; }
.launch-error { margin-top: .4rem; max-width: 520px; font-size: .78rem; line-height: 1.35; color: #e08a8a; }
.obsolete-section { margin-top: 1.25rem; padding: .75rem 1rem; border: 1px solid #cc6d6d44; border-radius: var(--radius); background: rgba(204,109,109,.06); }
.obsolete-notice { font-size: .8rem; color: #cc6d6d; margin: 0 0 .5rem; }
.obsolete-list { margin: 0 0 .75rem 1rem; padding: 0; font-size: .75rem; color: var(--text-muted); list-style: disc; }
.obsolete-list li { margin-bottom: .2rem; word-break: break-all; }

.play-bar {
  background: linear-gradient(180deg, var(--bg-void), var(--bg-deep));
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: .85rem 1.5rem;
  gap: 1.5rem;
}
.play-status-col { display: flex; flex-direction: column; gap: .4rem; flex: 1; min-width: 0; }
.play-status { display: flex; align-items: center; gap: .5rem; font-size: .78rem; color: var(--text-muted); }
.status-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.dot-green { background: #6dcc6d; box-shadow: 0 0 8px #6dcc6d; }
.dot-gold { background: var(--gold); box-shadow: 0 0 8px var(--gold-glow); animation: pulse-dot 1.4s ease-in-out infinite; }
.dot-red { background: #cc6d6d; box-shadow: 0 0 8px #cc6d6d; }
.dot-grey { background: #555; }

.server-block { margin-top: 1.25rem; padding-top: 1rem; border-top: 1px solid var(--border); }
.server-status { display: flex; align-items: center; gap: .45rem; padding: .3rem .7rem; }
.server-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
.server-text { font-size: .72rem; color: var(--text-muted); }
@keyframes pulse-dot { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }

.progress-track {
  width: 100%;
  max-width: 360px;
  height: 6px;
  background: rgba(0,0,0,.35);
  border: 1px solid var(--border);
  border-radius: 999px;
  overflow: hidden;
}
.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, #b8861e, var(--gold));
  box-shadow: 0 0 6px var(--gold-glow);
  transition: width .2s ease;
}

.play-actions { display: flex; align-items: center; gap: .75rem; flex-shrink: 0; }
.btn-later { font-size: .78rem; padding: .55rem 1rem; letter-spacing: 0; text-transform: none; }

.btn-play {
  padding: .8rem 2.75rem;
  font-size: 1rem;
  letter-spacing: .06em;
}
.btn-play:disabled { box-shadow: none; }
</style>
