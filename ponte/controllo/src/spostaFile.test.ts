import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { spostaFile } from './riconoscimento.ts'

describe('spostaFile (clip dei brani sconosciuti, 19/12/2026)', () => {
  it('sposta il file nella stessa cartella e tra dischi diversi', () => {
    const a = mkdtempSync(join(tmpdir(), 'sposta-'))
    writeFileSync(join(a, 'clip.mp3'), 'audio')
    spostaFile(join(a, 'clip.mp3'), join(a, '1.mp3'))
    expect(readFileSync(join(a, '1.mp3'), 'utf8')).toBe('audio')
    // /dev/shm è un disco diverso da /tmp (dove c'è): rename darebbe EXDEV come nel contenitore del server
    if (existsSync('/dev/shm') && statSync('/dev/shm').dev !== statSync(a).dev) {
      const b = mkdtempSync('/dev/shm/sposta-')
      spostaFile(join(a, '1.mp3'), join(b, '2.mp3'))
      expect(readFileSync(join(b, '2.mp3'), 'utf8')).toBe('audio')
      expect(existsSync(join(a, '1.mp3'))).toBe(false)
    }
  })
})
