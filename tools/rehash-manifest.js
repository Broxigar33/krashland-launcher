#!/usr/bin/env node
/**
 * Certifie le manifest : calcule l'empreinte SHA-256 de CHAQUE fichier distribué (y compris les très gros patchs qui
 * n'en avaient pas) à partir de la copie de référence locale, contrôle les tailles, et signe le résultat.
 *
 * Contrairement à generate-manifest.js, cet outil ne parcourt PAS le dossier du jeu : il part du manifest en ligne et
 * ne traite que les fichiers qui y figurent (aucun fichier de test, .off, .bak… ne peut entrer dans la distribution).
 * La liste « obsolete » et les dates (mtime) du manifest d'origine sont conservées telles quelles.
 *
 * Usage :
 *   node tools/rehash-manifest.js <manifest-en-ligne.json> <dossier_client> <nouvelle_version> [--out=manifest.json]
 *        [--key=manifest-signing.pem] [--cache=hash-cache.json] [--skip=prefixe1,prefixe2,...]
 *
 * Règles de sécurité :
 *   - fichier absent localement, ou de taille différente du manifest : le manifest n'est PAS modifié pour ce fichier,
 *     l'écart est listé dans le rapport (c'est à toi de décider lequel des deux est le bon) ;
 *   - fichier dont l'empreinte calculée diffère d'une empreinte déjà présente : idem, signalé et non écrasé.
 *   Le manifest produit n'est donc écrit que sur des faits vérifiés ; il est signé seulement s'il n'y a AUCUN écart
 *   (sinon un écart pourrait être certifié par erreur).
 *
 * --skip : fichiers (ou dossiers, par préfixe de chemin) qu'on NE recontrôle PAS en local, parce que la copie locale est
 * volontairement en avance (version en cours de test, pas encore distribuée). Leur ligne du manifest en ligne est
 * conservée telle quelle ; ils sont comptés à part dans le rapport. Un fichier ignoré qui n'a pas d'empreinte reste un écart.
 *
 * Un cache (nom, taille, date) évite de tout relire si le calcul est interrompu puis relancé.
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const args = process.argv.slice(2)
if (args.length < 3) {
  console.error('Usage: node rehash-manifest.js <manifest-en-ligne.json> <dossier_client> <nouvelle_version> [--out=..] [--key=..] [--cache=..]')
  process.exit(1)
}
const [manifestPath, clientDir, version] = args
let out = 'manifest.json'
let keyPath = process.env.KRASH_SIGN_KEY || null
let cachePath = 'hash-cache.json'
let skip = []
for (const a of args.slice(3)) {
  if (a.startsWith('--out=')) out = a.slice(6)
  else if (a.startsWith('--key=')) keyPath = a.slice(6)
  else if (a.startsWith('--cache=')) cachePath = a.slice(8)
  else if (a.startsWith('--skip=')) skip = a.slice(7).split(',').map((x) => x.trim()).filter(Boolean)
}

function sha256File(p, onChunk) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    const s = fs.createReadStream(p, { highWaterMark: 8 * 1024 * 1024 })
    s.on('data', (c) => { h.update(c); onChunk?.(c.length) })
    s.on('error', reject)
    s.on('end', () => resolve(h.digest('hex')))
  })
}

function loadCache() {
  try { return JSON.parse(fs.readFileSync(cachePath, 'utf8')) } catch { return {} }
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const cache = loadCache()
  const total = manifest.files.reduce((a, f) => a + f.size, 0)
  const started = Date.now()
  let doneBytes = 0
  const report = { ok: 0, filled: 0, confirmed: 0, skipped: [], absent: [], size: [], differs: [] }
  const outFiles = []

  console.log(`Manifest d'origine : version ${manifest.version}, ${manifest.files.length} fichiers, ${(total / 1e9).toFixed(1)} Go`)
  console.log(`Dossier de référence : ${clientDir}\n`)

  let n = 0
  for (const f of manifest.files) {
    n++
    const full = path.join(clientDir, ...f.path.split('/'))
    const entry = { ...f }
    if (skip.some((pre) => f.path === pre || f.path.startsWith(pre)) && f.sha256) {
      report.skipped.push(f.path)
      outFiles.push(entry)
      doneBytes += f.size
      continue
    }
    let st
    try { st = fs.statSync(full) } catch {
      console.log(`[${n}/${manifest.files.length}] ABSENT   ${f.path}`)
      report.absent.push(f.path)
      outFiles.push(entry)
      doneBytes += f.size
      continue
    }
    if (st.size !== f.size) {
      console.log(`[${n}/${manifest.files.length}] TAILLE   ${f.path} (local ${st.size}, manifest ${f.size})`)
      report.size.push({ path: f.path, local: st.size, manifest: f.size })
      outFiles.push(entry)
      doneBytes += f.size
      continue
    }

    const key = `${f.path}|${st.size}|${Math.floor(st.mtimeMs)}`
    let hash = cache[key]
    let fromCache = !!hash
    if (!hash) {
      const t0 = Date.now()
      hash = await sha256File(full, (len) => { doneBytes += len })
      cache[key] = hash
      try { fs.writeFileSync(cachePath, JSON.stringify(cache)) } catch {}
      if (f.size > 200 * 1024 * 1024) {
        const secs = Math.max(1, (Date.now() - t0) / 1000)
        console.log(`    ${f.path} : ${(f.size / 1e6 / secs).toFixed(0)} Mo/s`)
      }
    } else doneBytes += f.size

    if (f.sha256 && f.sha256 !== hash) {
      console.log(`[${n}/${manifest.files.length}] EMPREINTE DIFFÉRENTE ${f.path}`)
      report.differs.push({ path: f.path, manifest: f.sha256, local: hash })
    } else if (f.sha256) {
      report.confirmed++
      entry.sha256 = hash
    } else {
      report.filled++
      entry.sha256 = hash
      console.log(`[${n}/${manifest.files.length}] EMPREINTE AJOUTÉE ${f.path} ${hash.slice(0, 16)}…`)
    }
    outFiles.push(entry)

    if (n % 20 === 0 || f.size > 200 * 1024 * 1024) {
      const elapsed = (Date.now() - started) / 1000
      const pct = ((doneBytes / total) * 100).toFixed(1)
      const eta = doneBytes > 0 ? Math.round((elapsed / doneBytes) * (total - doneBytes) / 60) : '?'
      console.log(`  → ${pct} % (${(doneBytes / 1e9).toFixed(1)}/${(total / 1e9).toFixed(1)} Go), reste ~${eta} min${fromCache ? ' [cache]' : ''}`)
    }
  }

  const gaps = report.absent.length + report.size.length + report.differs.length
  const result = {
    ...manifest,
    version,
    generatedAt: new Date().toISOString(),
    fileCount: outFiles.length,
    totalSize: outFiles.reduce((a, f) => a + f.size, 0),
    files: outFiles
  }
  const missing = outFiles.filter((f) => !f.sha256).length

  fs.writeFileSync(out, JSON.stringify(result, null, 2))
  console.log('\n──── RAPPORT ────')
  console.log(`Fichiers : ${outFiles.length}`)
  console.log(`  empreinte confirmée (identique à l'ancienne) : ${report.confirmed}`)
  console.log(`  empreinte ajoutée                            : ${report.filled}`)
  console.log(`  conservés sans recontrôle local (--skip)     : ${report.skipped.length}`)
  console.log(`  sans empreinte (écart, voir ci-dessous)      : ${missing}`)
  console.log(`  ABSENTS en local        : ${report.absent.length}`)
  console.log(`  TAILLE différente       : ${report.size.length}`)
  console.log(`  EMPREINTE différente    : ${report.differs.length}`)
  report.absent.forEach((p) => console.log('   absent  ', p))
  report.size.forEach((s) => console.log(`   taille   ${s.path} local=${s.local} manifest=${s.manifest}`))
  report.differs.forEach((d) => console.log(`   empreinte ${d.path}\n      manifest=${d.manifest}\n      local   =${d.local}`))
  fs.writeFileSync(out + '.rapport.json', JSON.stringify(report, null, 2))

  if (gaps === 0 && missing === 0) {
    if (keyPath && fs.existsSync(keyPath)) {
      const sig = crypto.sign(null, fs.readFileSync(out), crypto.createPrivateKey(fs.readFileSync(keyPath)))
      fs.writeFileSync(out + '.sig', sig.toString('base64'))
      console.log(`\n✔ AUCUN ÉCART. Manifest ${version} écrit et signé : ${out} + ${out}.sig`)
    } else {
      console.log(`\n✔ Aucun écart, mais clé de signature introuvable : manifest NON signé (${keyPath || 'aucune clé indiquée'}).`)
    }
  } else {
    try { fs.unlinkSync(out + '.sig') } catch {}
    console.log(`\n⚠ ${gaps} écart(s) : manifest écrit pour examen (${out}) mais NON signé. Ne pas l'envoyer en ligne tel quel.`)
  }
}

main().catch((err) => { console.error('ERREUR', err); process.exit(1) })
