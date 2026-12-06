import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpegStatic from 'ffmpeg-static'
import { describe, expect, it } from 'vitest'
import { SECONDI_LIVE, secondiApplausi } from '../src/core/liveAudio'

const ffmpeg = ffmpegStatic as unknown as string
const dir = mkdtempSync(join(tmpdir(), 'live-'))
const gen = (name: string, filter: string, inputs: string[]): string => {
  const out = join(dir, name)
  execFileSync(ffmpeg, ['-v', 'error', '-y', ...inputs.flatMap((i) => ['-f', 'lavfi', '-i', i]), '-filter_complex', filter, '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k', out])
  return out
}
// "musica": accordo di sinusoidi; "applausi": rumore rosa a raffiche
const MUSICA = ['sine=f=220:d=60', 'sine=f=277:d=60', 'sine=f=330:d=60']
const APPLAUSI = 'anoisesrc=c=pink:a=0.3:d=8'
/**
 * "Rock": chitarra distorta (onde quadre, tantissime armoniche), basso, cassa, rullante e charleston (rumore a
 * colpi): il tipo di brano che la prima versione scambiava per un live.
 */
const ROCK = [
  'aevalsrc=0.25*sgn(sin(2*PI*110*t))+0.2*sgn(sin(2*PI*165*t))+0.15*sgn(sin(2*PI*220.5*t))+0.3*sin(2*PI*55*t)' +
    '+0.6*sin(2*PI*60*t)*exp(-30*mod(t\\,0.5))' +
    '+0.25*(random(0)-0.5)*2*exp(-12*mod(t+0.25\\,0.5))' +
    '+0.12*(random(1)-0.5)*2*exp(-60*mod(t\\,0.125)):s=44100:d=60'
]

describe('live riconosciuti dal suono', () => {
  it('applausi all\'inizio e alla fine: live; musica con silenzio: no', async () => {
    const live = gen('live.mp3', '[3]highpass=f=300,tremolo=f=9:d=0.8[a];[0][1][2]amix=3,volume=3[m];[4]highpass=f=300,tremolo=f=9:d=0.8[b];[a][m][b]concat=n=3:v=0:a=1', [...MUSICA, APPLAUSI, APPLAUSI])
    const soloFine = gen('fine.mp3', '[0][1][2]amix=3,volume=3[m];[3]highpass=f=300,tremolo=f=9:d=0.8[b];[m][b]concat=n=2:v=0:a=1', [...MUSICA, APPLAUSI])
    const studio = gen('studio.mp3', '[0][1][2]amix=3,volume=3[m];[3][m][4]concat=n=3:v=0:a=1', [...MUSICA, 'anullsrc=r=44100:cl=stereo:d=1', 'anullsrc=r=44100:cl=stereo:d=2'])
    expect(await secondiApplausi(ffmpeg, live, undefined, 76)).toBeGreaterThanOrEqual(SECONDI_LIVE)
    expect(await secondiApplausi(ffmpeg, soloFine, undefined, 68)).toBeGreaterThanOrEqual(SECONDI_LIVE)
    expect(await secondiApplausi(ffmpeg, studio, undefined, 63)).toBe(0)
    // senza durata (niente riferimento dal mezzo) vale la soglia fissa
    expect(await secondiApplausi(ffmpeg, live)).toBeGreaterThanOrEqual(SECONDI_LIVE)
    expect(await secondiApplausi(ffmpeg, studio)).toBe(0)
  }, 60_000)

  it('i secondi contati non superano mai quelli letti (prima versione: centinaia di "secondi")', async () => {
    const live = gen('live2.mp3', '[3]highpass=f=300,tremolo=f=9:d=0.8[a];[0][1][2]amix=3,volume=3[m];[a][m]concat=n=2:v=0:a=1', [...MUSICA, 'anoisesrc=c=pink:a=0.3:d=30'])
    const s = await secondiApplausi(ffmpeg, live, undefined, 90)
    expect(s).toBeGreaterThanOrEqual(8)
    expect(s).toBeLessThanOrEqual(12)
  }, 60_000)

  it('rock con chitarre distorte e piatti: non è un live; con applausi in fondo sì', async () => {
    const rock = gen('rock.mp3', '[0]volume=1', ROCK)
    expect(await secondiApplausi(ffmpeg, rock, undefined, 60)).toBeLessThan(SECONDI_LIVE)
    const rockLive = gen('rocklive.mp3', '[1]highpass=f=300,tremolo=f=9:d=0.8[b];[0][b]concat=n=2:v=0:a=1', [...ROCK, APPLAUSI])
    expect(await secondiApplausi(ffmpeg, rockLive, undefined, 68)).toBeGreaterThanOrEqual(SECONDI_LIVE)
  }, 60_000)

  it('file illeggibile: errore', async () => {
    await expect(secondiApplausi(ffmpeg, join(dir, 'non-esiste.mp3'))).rejects.toThrow()
  })
})
