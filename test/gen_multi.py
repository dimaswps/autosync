#!/usr/bin/env python3
"""Synthetic 8-person shoot in a realistic folder tree (macOS: uses `say`).

Eight people talk in turns for six minutes. Cameras roll in three takes;
recorders do not all follow the takes:

  Footage/
    CAM A MASTER/PRIVATE/M4ROOT/CLIP/C0001.MP4 ...  camera audio = lav of P1
    Side A/DCIM/100CANON/MVI_0101.MP4 ...            camera audio = lav of P2
    Side B/B001.MOV ...                              on-camera mic, clock drift
    Side C/C_0001.MP4 ...                            far mic, stopped mid take 2,
                                                     plus one unrelated b-roll clip
    Audio/Zoom F6/251201_00N/..._LR.WAV, _Tr1-4.WAV  lavs P3-P6, one folder per take
    Audio/DJI P7/DJI_0001.WAV                        lav P7, rolling the whole time
    Audio/DJI P8/DJI_0002.WAV, DJI_0003.WAV          lav P8, rolling, file split

truth.json records each file's world start, its take (0 = spans takes) and
the sources the scanner is expected to find.
"""
import json
import os
import random
import subprocess
import sys

import numpy as np

OUT = sys.argv[1] if len(sys.argv) > 1 else 'multi'
# --sony: lay the shoot out like a real one from a Sony + Zoom + DJI kit:
# master camera with 4 mono streams (talent mics on 1-2, 3-4 silent), Zoom
# takes under AUDIO/CLIP ON/FOLDER01/ZOOM000N at 96 kHz, DJI one level deeper.
SONY = '--sony' in sys.argv
SIDE = {k: (f'CAM/SIDE CAM {k}' if SONY else f'Side {k}') for k in 'ABC'}
ROOT = os.path.join(OUT, 'Footage')
TMP = os.path.join(OUT, '_tmp')
os.makedirs(TMP, exist_ok=True)
SR = 16000
T = 365.0
rng = random.Random(42)
nrng = np.random.default_rng(42)

VOICES = ['Samantha', 'Daniel', 'Karen', 'Moira', 'Rishi', 'Aman', 'Eddy (English (US))', 'Flo (English (US))']
SUBJ = ['the camera', 'my brother', 'our editor', 'the new studio', 'this lens', 'the client', 'every guest',
        'that microphone', 'the lighting kit', 'our audience', 'the sponsor', 'the drone']
VERB = ['really changed', 'completely ruined', 'quietly improved', 'never matched', 'somehow doubled',
        'barely survived', 'totally surprised', 'slowly replaced']
OBJ = ['the whole schedule', 'our morning routine', 'the color grade', 'the final episode', 'my weekend plans',
       'the budget meeting', 'the thumbnail test', 'the first interview', 'the live stream', 'the export settings']
TAIL = ['last week.', 'without telling anyone.', 'and nobody noticed.', 'right before the deadline.',
        'which was honestly funny.', 'so we started again.', 'in the middle of the night.', '']


def sentence():
    return f'{rng.choice(SUBJ).capitalize()} {rng.choice(VERB)} {rng.choice(OBJ)} {rng.choice(TAIL)}'.strip()


def load(path):
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'])
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)


def write_wav(path, x, channels=1):
    data = np.clip(x, -1, 1).astype(np.float32)
    if channels == 2:
        data = np.stack([data, data * 0.9], axis=1).reshape(-1)
    raw = os.path.join(TMP, 'raw.f32')
    data.tofile(raw)
    return raw


# --- the conversation -----------------------------------------------------
N = int(T * SR)
tracks = np.zeros((8, N))
t, k = 0.5, 0
while t < T - 1:
    spk = rng.randrange(8)
    aiff = os.path.join(TMP, f'u{k}.aiff')
    subprocess.run(['say', '-v', VOICES[spk], '-o', aiff, sentence()], check=True)
    u = load(aiff) * (0.6 + 0.3 * rng.random())
    i0 = int(t * SR)
    i1 = min(N, i0 + len(u))
    tracks[spk, i0:i1] += u[:i1 - i0]
    t += len(u) / SR + rng.uniform(0.15, 0.9)
    k += 1
print(f'{k} utterances')

room_tone = nrng.normal(0, 0.004, N)
mix = tracks.sum(axis=0)


def lav(p):
    others = mix - tracks[p]
    return tracks[p] + 0.07 * others + nrng.normal(0, 0.002, N)


def room(gain, noise, smear):
    kernel = np.exp(-np.arange(int(smear * SR)) / (0.3 * smear * SR))
    kernel /= kernel.sum()
    wet = np.convolve(mix, kernel, mode='same')
    return gain * (0.6 * mix + 0.4 * wet) + room_tone + nrng.normal(0, noise, N)


def window(sig, start, end, ppm=0.0):
    """Samples a device hears from world time start..end; ppm > 0 = fast clock."""
    n_out = int((end - start) * SR)
    if ppm == 0:
        return sig[int(start * SR):int(start * SR) + n_out]
    tw = start + np.arange(n_out) / SR * (1 + ppm * 1e-6)
    return np.interp(tw * SR, np.arange(N), sig)


truth = {}


def emit(rel, sig, start, end, take, source, kind, ppm=0.0, channels=2, created=None, streams=None, silent=0, rate=48000):
    path = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    x = window(sig, start, end, ppm)
    raw = write_wav(path, x, channels)
    dur = len(x) / SR
    meta = []
    if created is not None:
        import datetime
        ts = datetime.datetime.fromtimestamp(1764550000 + created, datetime.timezone.utc)
        meta = ['-metadata', 'creation_time=' + ts.strftime('%Y-%m-%dT%H:%M:%S.000000Z')]
    audio_in = ['-f', 'f32le', '-ar', str(SR), '-ac', str(channels), '-i', raw]
    if streams is not None:
        # One mono stream per signal, then silent streams (unused inputs).
        ins, maps = [], []
        for k, extra in enumerate([sig] + streams):
            r = os.path.join(TMP, f'stream{k}.f32')
            np.clip(window(extra, start, end, ppm), -1, 1).astype(np.float32).tofile(r)
            ins += ['-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', r]
            maps += ['-map', f'{k}:a']
        for k in range(silent):
            ins += ['-f', 'lavfi', '-i', f'anullsrc=r=48000:cl=mono:d={dur}']
            maps += ['-map', f'{len(streams) + 1 + k}:a']
        vid = len(streams) + 1 + silent
        subprocess.run(['ffmpeg', '-v', 'error', '-y', *ins,
                        '-f', 'lavfi', '-i', f'testsrc2=size=320x180:rate=30000/1001:duration={dur}',
                        '-map', f'{vid}:v', *maps, '-c:v', 'libx264', '-preset', 'ultrafast',
                        '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-shortest', *meta, path], check=True)
    elif kind == 'camera':
        subprocess.run(['ffmpeg', '-v', 'error', '-y', *audio_in,
                        '-f', 'lavfi', '-i', f'testsrc2=size=320x180:rate=30000/1001:duration={dur}',
                        '-map', '1:v', '-map', '0:a', '-c:v', 'libx264', '-preset', 'ultrafast',
                        '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-shortest', *meta, path], check=True)
    else:
        subprocess.run(['ffmpeg', '-v', 'error', '-y', *audio_in, '-ar', str(rate), '-c:a', 'pcm_s24le', *meta, path],
                       check=True)
    truth[os.path.basename(path)] = {'source': source, 'kind': kind, 'take': take,
                                     'world_start': start, 'drift_ppm': ppm}
    print(f'{rel:55s} {start:7.2f} → {end:7.2f}')


TAKES = {1: (6.0, 100.0), 2: (140.0, 230.0), 3: (262.0, 352.0)}

cam_a = lav(0)
side_a = lav(1)
side_b = room(0.5, 0.01, 0.08)
side_c = room(0.25, 0.03, 0.2)

for take, (s, e) in TAKES.items():
    j = rng.uniform(-1.5, 1.5)
    if SONY:
        emit(f'CAM/MASTER CAM/M4ROOT/CLIP/A000{take}.MP4', cam_a, s + j, e + j, take, 'CAM/MASTER CAM', 'camera',
             created=s, streams=[lav(1)], silent=2)
    else:
        emit(f'CAM A MASTER/PRIVATE/M4ROOT/CLIP/C000{take}.MP4', cam_a, s + j, e + j, take, 'CAM A MASTER', 'camera', created=s)
    emit(f'{SIDE["A"]}/DCIM/100CANON/MVI_010{take}.MP4', side_a, s + 1.3 + j, e - 0.7, take, SIDE['A'], 'camera', created=s)
    emit(f'{SIDE["B"]}/B00{take}.MOV', side_b, s + 2.17, e + 0.4, take, SIDE['B'], 'camera', ppm=20, created=s)
    if take == 2:
        emit(SIDE['C'] + '/C_0002.MP4', side_c, s + 0.6, 180.0, take, SIDE['C'], 'camera', created=s)
        emit(SIDE['C'] + '/C_0003.MP4', side_c, 186.4, e - 1.0, take, SIDE['C'], 'camera', created=186)
    else:
        emit(f'{SIDE["C"]}/C_000{take if take == 1 else 4}.MP4', side_c, s + 0.9, e - 0.3, take, SIDE['C'], 'camera', created=s)

    # Zoom F6: one folder per take, lavs of P3..P6 plus an LR mix.
    zs, ze = s - 3.0, e + 2.5
    if SONY:
        folder = f'AUDIO/CLIP ON/FOLDER01/ZOOM000{take}'
        for n in range(3):
            emit(f'{folder}/ZOOM000{take}_Tr{n + 1}.WAV', lav(2 + n), zs, ze, take, 'AUDIO/CLIP ON', 'audio',
                 channels=1, rate=96000)
        continue
    folder = f'Audio/Zoom F6/251201_00{take}'
    emit(f'{folder}/251201_00{take}_LR.WAV', tracks[2:6].sum(axis=0) + room_tone, zs, ze, take, 'Audio/Zoom F6', 'audio')
    for n in range(4):
        emit(f'{folder}/251201_00{take}_Tr{n + 1}.WAV', lav(2 + n), zs, ze, take, 'Audio/Zoom F6', 'audio', channels=1)

if SONY:
    d = 'AUDIO/DJI/SALMAN/DJI_Audio_001'
    emit(f'{d}/DJI_01_20261130_163622.WAV', lav(6), 1.2, 181.2, 0, 'AUDIO/DJI', 'audio', channels=1)
    emit(f'{d}/DJI_02_20261130_164155.WAV', lav(6), 181.2, T - 2, 0, 'AUDIO/DJI', 'audio', channels=1)
else:
  emit('Audio/DJI P7/DJI_0001.WAV', lav(6), 0.0, T - 1, 0, 'Audio/DJI P7', 'audio', channels=1)
  emit('Audio/DJI P8/DJI_0002.WAV', lav(7), 1.2, 181.2, 0, 'Audio/DJI P8', 'audio', channels=1)
  emit('Audio/DJI P8/DJI_0003.WAV', lav(7), 181.2, T - 2, 0, 'Audio/DJI P8', 'audio', channels=1)

# Unrelated b-roll on Side C: street noise, no shared sound.
broll = nrng.normal(0, 0.05, N) * (0.5 + 0.5 * np.sin(np.arange(N) / SR * 0.7))
emit(SIDE['C'] + '/C_0005.MP4', broll, 10.0, 40.0, 9, SIDE['C'], 'camera', created=400)

# Sidecars and proxies the scanner must skip.
for junk in ['CAM A MASTER/PRIVATE/M4ROOT/CLIP/C0001M01.XML', 'CAM A MASTER/PRIVATE/M4ROOT/THMBNL/C0001T01.JPG',
             SIDE['A'] + '/DCIM/100CANON/MVI_0101.THM']:
    p = os.path.join(ROOT, junk)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    open(p, 'w').write('x')

expected = {'CAM A MASTER': 'camera', 'Side A': 'camera', 'Side B': 'camera', 'Side C': 'camera',
            'Audio/Zoom F6': 'audio', 'Audio/DJI P7': 'audio', 'Audio/DJI P8': 'audio'}
if SONY:
    expected = {'CAM/MASTER CAM': 'camera', 'CAM/SIDE CAM A': 'camera', 'CAM/SIDE CAM B': 'camera', 'CAM/SIDE CAM C': 'camera',
                'AUDIO/CLIP ON': 'audio', 'AUDIO/DJI': 'audio'}
with open(os.path.join(OUT, 'truth.json'), 'w') as fh:
    json.dump({'scan': True, 'root': 'Footage', 'master': 'CAM/MASTER CAM' if SONY else 'CAM A MASTER', 'sources': expected, 'files': truth}, fh, indent=1)
print('ok ->', OUT)
