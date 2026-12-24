// Configuration centrale du launcher — à adapter à la prod
export default {
  // URL de l'API backend Krashland (même backend que le site web)
  API_BASE_URL: process.env.KRASH_API_URL || 'https://krashland.fr/api',

  // URL du manifest de fichiers du jeu (liste + hash, hébergé sur le serveur web Krashland).
  // Le manifest ET tous les fichiers du client (Wow.exe, Data/, etc.) doivent vivre dans
  // CE MÊME dossier distant : le launcher déduit l'URL de chaque fichier en remplaçant
  // juste "manifest.json" par son chemin relatif (voir gameManager.js, getUrlForFile).
  MANIFEST_URL: process.env.KRASH_MANIFEST_URL || 'https://www.krashland.fr/repo/client/manifest.json',

  // Clé publique (Ed25519) qui vérifie la signature du manifest (manifest.json.sig). La clé privée n'est
  // jamais dans ce dépôt : elle reste sur le PC de l'administrateur (voir tools/generate-manifest.js).
  MANIFEST_PUBLIC_KEY: `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAz7VAm5EFq2ErzTuQneKSwrdlLibdpZGtI8Z9+IE+sbw=
-----END PUBLIC KEY-----`,

  // Téléchargement des gros fichiers en plusieurs flux : nombre de connexions et taille minimale du fichier.
  DOWNLOAD_CONNECTIONS: Number(process.env.KRASH_DL_CONNECTIONS) || 4,
  SEGMENT_MIN_BYTES: Number(process.env.KRASH_SEGMENT_MIN) || 200 * 1024 * 1024,

  // Anciens patchs : distribués par le launcher au 24 novembre 2026 (manifests 1.0.17 à 1.0.21) puis retirés du
  // manifest (à partir de la 1.0.24). Les joueurs qui les ont encore peuvent avoir des apparences cassées
  // (personnage nu, monture invisible) car ils se chargent avec les patchs actuels. Le launcher 1.0.9 les supprime
  // UNE fois ; un fichier qui figure dans le manifest actuel n'est jamais touché.
  LEGACY_PATCHES: [
    'Data/Patch-W.mpq', 'Data/Patch-XR.mpq', 'Data/Patch-XS.mpq', 'Data/Patch-XT.mpq', 'Data/Patch-YW.mpq',
    'Data/patch-G.mpq', 'Data/patch-Y.mpq'
  ],
  LEGACY_CLEANUP_ID: '1.0.9',

  // Serveur de secours : utilisé si le serveur principal est injoignable pour le manifest
  // ou pour un fichier individuel (après épuisement des retries sur le primaire).
  // Doit exposer la même arborescence que MANIFEST_URL (manifest.json + Data/, etc.).
  // null = pas de fallback configuré.
  // 2026-09 : l'ancien serveur de secours (51.75.19.40) a été coupé. Le laisser
  // configuré ne servait qu'à ajouter 3 retries vers une IP morte après chaque
  // échec du primaire, et à remonter dans l'UI l'erreur du fallback (ECONNREFUSED)
  // au lieu de la vraie cause côté krashland.fr.
  MANIFEST_FALLBACK_URL: process.env.KRASH_MANIFEST_FALLBACK_URL || null,

  // Volume (en octets) à partir duquel le launcher demande confirmation au joueur
  // avant de lancer un téléchargement. En dessous, il télécharge sans l'interrompre.
  CONFIRM_THRESHOLD_BYTES: Number(process.env.KRASH_CONFIRM_THRESHOLD) || 1024 * 1024 * 1024,

  // Liens externes
  WEBSITE_URL: process.env.KRASH_WEBSITE_URL || 'https://krashland.fr',
  DISCORD_URL: 'https://discord.gg/MfWpPBDCcm',
  VOTE_URL: 'https://serveur-prive.net/world-of-warcraft/krashland/vote',
  YOUTUBE_URL: 'https://www.youtube.com/@Krashland',
  // Serveur de jeu (celui du realmlist) : sert au test « serveur en ligne » fait depuis le launcher.
  GAME_HOST: process.env.KRASH_GAME_HOST || 'krashland.fr',
  GAME_PORT: Number(process.env.KRASH_GAME_PORT) || 8085,
  // Réseaux sociaux : un lien vide n'est pas affiché dans le launcher.
  INSTAGRAM_URL: process.env.KRASH_INSTAGRAM_URL || 'https://www.instagram.com/krashlandwow/',
  FACEBOOK_URL: process.env.KRASH_FACEBOOK_URL || 'https://www.facebook.com/people/Krashland/61578664487860/',
  TIKTOK_URL: process.env.KRASH_TIKTOK_URL || 'https://www.tiktok.com/@krashland.wow',
  TWITCH_URL: process.env.KRASH_TWITCH_URL || 'https://www.twitch.tv/krashlandwow',
  // Identifiant technique de la chaîne (UC...) : laissé à null, il est lu automatiquement
  // depuis la page @Krashland au premier affichage de la rubrique Vidéos.
  YOUTUBE_CHANNEL_ID: null,

  // Realmlist par défaut écrit dans Data/frFR/realmlist.wtf lors de l'install
  // (c'est le seul realmlist.wtf lu par le client 3.3.5 — celui à la racine
  // du dossier d'install n'est jamais pris en compte par le jeu).
  REALMLIST: 'set realmlist krashland.fr',

  // Locale du client distribué : dossier Data/<LOCALE>/ où vit le vrai realmlist.wtf.
  REALMLIST_LOCALE: 'frFR'
}
