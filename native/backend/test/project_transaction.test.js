'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const modulePath = path.resolve(__dirname, '../lib/project_transaction')
const revision = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const context = { assertOwned: async () => {} } // Save/recovery mechanics; lease integration tested separately.
function fixture(t) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'as-project-transaction-')))
  const file = path.join(folder, 'project.json'),
    old = Buffer.from('{"albumPages":{},"marker":"old customer project"}\n')
  fs.writeFileSync(file, old)
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  return { folder, file, old, data: { albumPages: {}, marker: 'new project' } }
}
function allFiles(folder) {
  const result = []
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name)
    if (entry.isDirectory()) result.push(...allFiles(file))
    else result.push(file)
  }
  return result
}

test('a durable project save keeps exact previous bytes in .bak and detached permanent history', async (t) => {
  const { saveProject, recoverProject } = require(modulePath),
    f = fixture(t)
  const result = await saveProject(f.file, f.data, revision(f.old), context)
  assert.equal(result.committed, true)
  assert.equal(JSON.parse(fs.readFileSync(f.file)).marker, 'new project')
  assert.equal(result.revision, revision(fs.readFileSync(f.file)))
  assert.deepEqual(fs.readFileSync(`${f.file}.bak`), f.old)
  const snapshots = allFiles(result.historyPath).filter((file) => fs.lstatSync(file).isFile())
  assert.ok(snapshots.some((file) => fs.readFileSync(file).equals(f.old)))
  fs.writeFileSync(`${f.file}.bak`, 'a later public backup edit')
  assert.ok(
    snapshots.some((file) => fs.readFileSync(file).equals(f.old)),
    'public .bak does not hard-link to retained old bytes',
  )
  assert.deepEqual((await recoverProject(f.file, context)).recovered, [])
})

test('unknown regular and symlink backups are retained without changing their referents', async (t) => {
  const { saveProject } = require(modulePath)
  for (const kind of ['regular', 'symlink']) {
    const f = fixture(t),
      manual = Buffer.from('unrelated customer backup'),
      outside = path.join(f.folder, 'customer.txt')
    fs.writeFileSync(outside, manual)
    if (kind === 'regular') fs.writeFileSync(`${f.file}.bak`, manual)
    else fs.symlinkSync(outside, `${f.file}.bak`)
    if (kind === 'symlink') {
      await assert.rejects(saveProject(f.file, f.data, revision(f.old), context), /regular|preserv/i)
      assert.deepEqual(fs.readFileSync(f.file), f.old)
      assert.equal(fs.readlinkSync(`${f.file}.bak`), outside)
      assert.deepEqual(fs.readFileSync(outside), manual)
      continue
    }
    const result = await saveProject(f.file, f.data, revision(f.old), context)
    assert.deepEqual(fs.readFileSync(`${f.file}.bak`), f.old)
    assert.deepEqual(fs.readFileSync(outside), manual)
    const retained = allFiles(result.historyPath)
    assert.ok(
      retained.some((file) =>
        kind === 'symlink'
          ? fs.lstatSync(file).isSymbolicLink() && fs.readlinkSync(file) === outside
          : fs.lstatSync(file).isFile() && fs.readFileSync(file).equals(manual),
      ),
    )
  }
})

test('a stale expected revision cannot replace the current project or its backup', async (t) => {
  const { saveProject } = require(modulePath),
    f = fixture(t),
    manual = Buffer.from('{"external":"current project"}')
  fs.writeFileSync(f.file, manual)
  fs.writeFileSync(`${f.file}.bak`, 'customer backup')
  await assert.rejects(saveProject(f.file, f.data, revision(f.old), context), /changed|revision/i)
  assert.deepEqual(fs.readFileSync(f.file), manual)
  assert.equal(fs.readFileSync(`${f.file}.bak`, 'utf8'), 'customer backup')
})

test('a manual project change at capture is restored exclusively and all baseline bytes remain', async (t) => {
  const { saveProject, recoverProject } = require(modulePath),
    f = fixture(t),
    exclusive = require('../lib/exclusive_rename'),
    rename = exclusive.renameExclusive
  const manual = Buffer.from('{"manual":"edited at capture"}')
  t.mock.method(exclusive, 'renameExclusive', async (from, to) => {
    if (from === f.file) fs.writeFileSync(from, manual)
    return rename(from, to)
  })
  await assert.rejects(saveProject(f.file, f.data, revision(f.old), context), /changed|revision|preserv/i)
  assert.deepEqual(fs.readFileSync(f.file), manual)
  assert.ok(allFiles(f.folder).some((file) => fs.lstatSync(file).isFile() && fs.readFileSync(file).equals(f.old)))
  t.mock.restoreAll()
  await recoverProject(f.file, context)
  assert.deepEqual(fs.readFileSync(f.file), manual)
})

test('a new project appearing during exclusive installation is preserved', async (t) => {
  const { saveProject, recoverProject } = require(modulePath),
    f = fixture(t),
    exclusive = require('../lib/exclusive_rename'),
    rename = exclusive.renameExclusive
  const manual = Buffer.from('{"manual":"new customer project in vacant name"}')
  t.mock.method(exclusive, 'renameExclusive', async (from, to) => {
    if (to === f.file && path.basename(from) === 'install-project.json') fs.writeFileSync(to, manual, { flag: 'wx' })
    return rename(from, to)
  })
  await assert.rejects(saveProject(f.file, f.data, revision(f.old), context), /exists|preserv|EEXIST/i)
  assert.deepEqual(fs.readFileSync(f.file), manual)
  t.mock.restoreAll()
  await recoverProject(f.file, context)
  assert.deepEqual(fs.readFileSync(f.file), manual)
})

const crash = `
const path=require('path'),exclusive=require(path.join(path.dirname(process.argv[1]),'exclusive_rename')),
  rename=exclusive.renameExclusive;
exclusive.renameExclusive=async(from,to)=>{await rename(from,to);const at=process.argv[4];
 if(at==='journal'&&path.basename(to).startsWith('save-')||at==='backup-captured'&&path.basename(to)==='captured-backup'
   ||at==='backup-installed'&&to===process.argv[2]+'.bak'
   ||at==='project-captured'&&path.basename(to)==='captured-project'||at==='project-installed'&&to===process.argv[2]
   ||at==='commit'&&path.basename(to)==='commit.json'){
  process.send({checkpoint:at},()=>process.kill(process.pid,'SIGKILL'));await new Promise(()=>{});
 }
};
require(process.argv[1]).saveProject(process.argv[2],{albumPages:{},marker:'new project'},process.argv[3],{
  assertOwned:async()=>{}}).then(()=>process.exit(0),e=>{console.error(e.stack);process.exit(2)});
`
for (const boundary of [
  'journal',
  'backup-captured',
  'backup-installed',
  'project-captured',
  'project-installed',
  'commit',
]) {
  test(`SIGKILL after ${boundary} recovers a complete revision and retains all old backup bytes`, async (t) => {
    const { recoverProject, recoveryLocation } = require(modulePath),
      f = fixture(t),
      backup = Buffer.from('previous unknown customer backup')
    fs.writeFileSync(`${f.file}.bak`, backup)
    const proc = spawn(process.execPath, ['-e', crash, modulePath, f.file, revision(f.old), boundary], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    let stderr = ''
    proc.stderr.on('data', (bytes) => {
      stderr += bytes
    })
    const done = new Promise((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })))
    t.after(async () => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
      await done
    })
    const event = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Crash boundary not reached: ${stderr}`)), 10000)
      proc.once('message', (value) => {
        clearTimeout(timer)
        resolve(value)
      })
      done.then((value) => {
        clearTimeout(timer)
        if (value.signal !== 'SIGKILL') reject(new Error(`Crash helper failed: ${JSON.stringify(value)} ${stderr}`))
      })
    })
    assert.equal(event.checkpoint, boundary)
    assert.equal((await done).signal, 'SIGKILL')
    if (boundary === 'project-captured')
      assert.deepEqual(await recoveryLocation(f.folder), {
        file: fs.realpathSync(f.folder) + path.sep + 'project.json',
        folder: fs.realpathSync(f.folder),
      })
    const result = await recoverProject(f.file, context)
    assert.equal(result.recovered.length, 1)
    if (boundary === 'commit') {
      assert.equal(JSON.parse(fs.readFileSync(f.file)).marker, 'new project')
      assert.deepEqual(fs.readFileSync(`${f.file}.bak`), f.old)
    } else {
      assert.deepEqual(fs.readFileSync(f.file), f.old)
      assert.deepEqual(fs.readFileSync(`${f.file}.bak`), backup)
    }
    assert.ok(
      allFiles(result.recovered[0]).some((file) => fs.lstatSync(file).isFile() && fs.readFileSync(file).equals(backup)),
    )
  })
}

for (const spelling of ['folder', 'file', 'symlink'])
  test(`normal album open recovers a killed real lease through its ${spelling} name`, async (t) => {
    const f = fixture(t),
      oldData = process.env.ALBUM_STUDIO_DATA_DIR
    process.env.ALBUM_STUDIO_DATA_DIR = path.join(f.folder, 'test-app-data')
    t.after(() => {
      if (oldData === undefined) delete process.env.ALBUM_STUDIO_DATA_DIR
      else process.env.ALBUM_STUDIO_DATA_DIR = oldData
    })
    const source = `
const path=require('path'),exclusive=require(path.join(path.dirname(process.argv[1]),'exclusive_rename')),
  rename=exclusive.renameExclusive;
exclusive.renameExclusive=async(from,to)=>{await rename(from,to);
  if(path.basename(to)==='captured-project'){process.send({captured:true},()=>process.kill(process.pid,'SIGKILL'));
  await new Promise(()=>{})}};
;(async()=>{const jobs=require(path.join(path.dirname(process.argv[1]),'jobs'));
  const lease=await jobs.reserveJob('render',process.argv[2]);
  await require(process.argv[1]).saveProject(process.argv[2],{albumPages:{},marker:'new project'},process.argv[3],{
  assertOwned:()=>lease.project.assertOwned()});})().catch(e=>{console.error(e.stack);process.exit(2)});
`
    const child = spawn(process.execPath, ['-e', source, modulePath, f.file, revision(f.old)], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    let stderr = ''
    child.stderr.on('data', (bytes) => {
      stderr += bytes
    })
    const done = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await done
    })
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Project capture did not occur: ${stderr}`)), 10000)
      child.once('message', () => {
        clearTimeout(timer)
        resolve()
      })
      done.then((state) => {
        clearTimeout(timer)
        if (state.signal !== 'SIGKILL') reject(new Error(`Capture failed: ${JSON.stringify(state)} ${stderr}`))
      })
    })
    assert.equal((await done).signal, 'SIGKILL')
    assert.equal(fs.existsSync(f.file), false)
    let input = spelling === 'folder' ? f.folder : f.file
    if (spelling === 'symlink') {
      input = path.join(f.folder, 'project-alias.json')
      fs.symlinkSync(f.file, input)
    }
    const opened = await require('../methods').methods['album.open']({ path: input }, { emit() {} })
    await require('../lib/proofs').proofsSettled(opened.path)
    assert.equal(opened.file, f.file)
    assert.equal(opened.path, f.folder)
    assert.deepEqual(fs.readFileSync(f.file), f.old)
  })

test('a save whose history retirement fails is reported as committed, with the exact retained path', async (t) => {
  const { saveProject } = require(modulePath),
    f = fixture(t),
    exclusive = require('../lib/exclusive_rename'),
    rename = exclusive.renameExclusive
  let retained
  t.mock.method(exclusive, 'renameExclusive', async (from, to) => {
    if (path.basename(path.dirname(to)) === 'history') {
      retained = from
      throw Object.assign(new Error('Simulated history disk failure'), { code: 'ENOSPC' })
    }
    return rename(from, to)
  })
  const failure = await saveProject(f.file, f.data, revision(f.old), context).then(
    () => null,
    (error) => error,
  )
  assert.ok(failure)
  assert.equal(failure.projectCommitted, true)
  assert.equal(failure.recoveryStage, retained)
  assert.match(failure.message, /project was saved/i)
  assert.equal(JSON.parse(fs.readFileSync(f.file)).marker, 'new project')
  assert.deepEqual(fs.readFileSync(`${f.file}.bak`), f.old)
})

test('a save stage whose journal is not JSON is kept, and the save names it', async (t) => {
  const { saveProject } = require(modulePath),
    f = fixture(t)
  const metadata = path.join(f.folder, `.album-studio-project-state-${revision('project.json').slice(0, 24)}`),
    stage = path.join(metadata, 'save-00000000-0000-4000-8000-000000000001')
  fs.mkdirSync(stage, { recursive: true })
  fs.writeFileSync(path.join(stage, 'journal.json'), '{not json', { mode: 0o400 })
  await assert.rejects(saveProject(f.file, f.data, revision(f.old), context), (error) => {
    assert.equal(
      error.message,
      `The project recovery journal is invalid JSON. Project recovery evidence is retained at ${stage}.` +
        ` Keep that folder and the current project/backup before retrying.`,
    )
    assert.deepEqual([error.code, error.recoveryStage], [undefined, stage])
    return true
  })
  assert.deepEqual(fs.readFileSync(f.file), f.old)
  assert.equal(fs.readFileSync(path.join(stage, 'journal.json'), 'utf8'), '{not json')
})

// A save that committed but couldn't retire its stage, which keeps the stage in place.
async function committedStage(t, f) {
  const { saveProject } = require(modulePath),
    exclusive = require('../lib/exclusive_rename'),
    rename = exclusive.renameExclusive
  let stage
  t.mock.method(exclusive, 'renameExclusive', async (from, to) => {
    if (path.basename(path.dirname(to)) !== 'history') return rename(from, to)
    stage = from
    throw Object.assign(new Error('Simulated history disk failure'), { code: 'ENOSPC' })
  })
  await assert.rejects(saveProject(f.file, f.data, revision(f.old), context), /project was saved/i)
  exclusive.renameExclusive.mock.restore()
  return stage
}

test('a damaged commit marker stops recovery and leaves the saved project in place', async (t) => {
  const { recoverProject } = require(modulePath)
  for (const [bytes, message] of [
    ['{not json', 'The project commit marker is invalid.'],
    ['null', 'The project commit marker does not match its journal.'],
  ]) {
    const f = fixture(t),
      stage = await committedStage(t, f),
      marker = path.join(stage, 'commit.json'),
      { mode } = fs.statSync(marker)
    fs.chmodSync(marker, 0o600)
    fs.writeFileSync(marker, bytes)
    fs.chmodSync(marker, mode)
    await assert.rejects(recoverProject(f.file, context), (error) => {
      assert.equal(
        error.message,
        `${message} Project recovery evidence is retained at ${stage}.` +
          ` Keep that folder and the current project/backup before retrying.`,
      )
      assert.equal(error.recoveryStage, stage)
      return true
    })
    assert.equal(JSON.parse(fs.readFileSync(f.file)).marker, 'new project')
    assert.deepEqual(fs.readFileSync(`${f.file}.bak`), f.old)
    assert.equal(fs.readFileSync(marker, 'utf8'), bytes)
  }
})

// The directory sync after a move fails: the move has happened, but the caller sees it fail.
function syncFailsAfterMove(t, moved) {
  const exclusive = require('../lib/exclusive_rename'),
    rename = exclusive.renameExclusive,
    open = fs.promises.open
  let armed = false
  t.mock.method(exclusive, 'renameExclusive', async (from, to) => {
    const result = await rename(from, to)
    if (moved(to)) armed = true
    return result
  })
  t.mock.method(fs.promises, 'open', async function (...args) {
    if (!armed) return open.apply(this, args)
    armed = false
    throw Object.assign(new Error('injected directory sync failure'), { code: 'EIO' })
  })
}
const stageNames = (f) => {
  const metadata = fs.readdirSync(f.folder).find((name) => name.startsWith('.album-studio-project-state-'))
  return fs.readdirSync(path.join(f.folder, metadata)).filter((name) => name.startsWith('save-'))
}

test('a save whose stage move fails its sync is rolled back and reported as not saved', async (t) => {
  const { saveProject } = require(modulePath),
    f = fixture(t)
  syncFailsAfterMove(t, (to) => /^save-/.test(path.basename(to)) && path.basename(path.dirname(to)) !== 'history')
  await assert.rejects(saveProject(f.file, f.data, revision(f.old), context), (error) => {
    assert.equal(error.message, 'injected directory sync failure')
    assert.deepEqual([error.code, error.projectCommitted, error.revision], ['EIO', undefined, undefined])
    return true
  })
  t.mock.restoreAll()
  assert.deepEqual(fs.readFileSync(f.file), f.old)
  assert.deepEqual(stageNames(f), [])
})

test('a save whose commit marker move fails its sync is reported as saved', async (t) => {
  const { saveProject } = require(modulePath),
    f = fixture(t)
  syncFailsAfterMove(t, (to) => path.basename(to) === 'commit.json')
  await assert.rejects(saveProject(f.file, f.data, revision(f.old), context), (error) => {
    assert.equal(
      error.message,
      'The project was saved, but recovery evidence needs review. injected directory sync failure',
    )
    assert.deepEqual(
      [error.code, error.projectCommitted, error.revision],
      ['EIO', true, revision(fs.readFileSync(f.file))],
    )
    return true
  })
  t.mock.restoreAll()
  assert.equal(JSON.parse(fs.readFileSync(f.file)).marker, 'new project')
  assert.deepEqual(fs.readFileSync(`${f.file}.bak`), f.old)
  assert.deepEqual(stageNames(f), [])
})

/** Bytes read from the project's files in `folder` while `run` executes; not the small journal and marker. */
async function projectBytesRead(t, folder, run) {
  const open = fs.promises.open,
    owners = new WeakMap(),
    probe = await open(__filename),
    proto = Object.getPrototypeOf(probe)
  await probe.close()
  const read = proto.read
  let bytes = 0
  t.mock.method(fs.promises, 'open', async (file, ...args) => {
    const handle = await open(file, ...args)
    owners.set(handle, String(file))
    return handle
  })
  t.mock.method(proto, 'read', async function (...args) {
    const result = await read.apply(this, args)
    const file = String(owners.get(this) || '')
    if (file.startsWith(folder) && !/\/(journal|commit)\.json$/.test(file)) bytes += result.bytesRead
    return result
  })
  try {
    await run()
  } finally {
    t.mock.restoreAll()
  }
  return bytes
}

test('a project save reads each retained snapshot once, so the journal checks cost no extra reads', async (t) => {
  const { saveProject } = require(modulePath),
    f = fixture(t),
    size = 2 * 1024 * 1024
  const project = (marker) => ({ albumPages: {}, marker, pad: crypto.randomBytes(size * 0.75).toString('base64') })
  fs.writeFileSync(f.file, JSON.stringify(project('old')))
  // Reads per byte saved. The current project when the save starts and its revision gate; the next
  // snapshot when written and as the source of its install copy, before and after copying; the old
  // snapshot likewise as its backup copy's source; both copies; the captured project; the installed
  // project and backup. A save that replaces a .bak also reads the old one when the save starts,
  // before capture and once captured, and keeps it as a snapshot. The journal checks before
  // installing, before retiring and after retiring compare identities, not bytes.
  for (const [round, budget] of [
    [1, 11],
    [2, 15],
  ]) {
    const before = fs.readFileSync(f.file),
      data = project(`next ${round}`),
      payload = Buffer.byteLength(JSON.stringify(data, null, 2))
    const reads =
      (await projectBytesRead(t, f.folder, () => saveProject(f.file, data, revision(before), context))) / payload
    assert.ok(reads <= budget, `save ${round} read each byte ${reads.toFixed(2)} times; the budget is ${budget}`)
    assert.equal(JSON.parse(fs.readFileSync(f.file)).marker, `next ${round}`)
  }
})

test('a retained snapshot rewritten in place while the save retires is read again and reported', async (t) => {
  const { saveProject } = require(modulePath),
    exclusive = require('../lib/exclusive_rename'),
    rename = exclusive.renameExclusive,
    f = fixture(t)
  let edited
  t.mock.method(exclusive, 'renameExclusive', async (from, to) => {
    if (!edited && path.basename(path.dirname(to)) === 'history') {
      edited = path.join(from, 'next-project.json') // Same size, different bytes, before retiring.
      const bytes = fs.readFileSync(edited)
      bytes[bytes.length - 2] ^= 0x01
      fs.chmodSync(edited, 0o600)
      fs.writeFileSync(edited, bytes)
    }
    return rename(from, to)
  })
  const error = await saveProject(f.file, f.data, revision(f.old), context).then(
    () => null,
    (e) => e,
  )
  assert.ok(edited)
  assert.ok(error)
  assert.equal(error.projectCommitted, true)
  assert.match(error.message, /retained project snapshot .*next-project\.json changed/)
  assert.equal(JSON.parse(fs.readFileSync(f.file)).marker, 'new project')
})
