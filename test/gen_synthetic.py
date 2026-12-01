#!/usr/bin/env python3
"""Generate a synthetic multicam shoot for testing AutoSync (macOS: uses `say`).

Three takes are "performed" on a shared world clock. A recorder, a master
camera and two side cameras each capture their own window of every take,
with different mic colouring, noise, reverb and gain. Side B is stopped and
restarted in the middle of take 2. Take 3 opens with a line repeated from
take 1 (a typical retake), to test that segments do not get swapped.

Writes media into OUT_DIR plus truth.json with each file's true start time.
"""
import json
import os
import subprocess
import sys

OUT = sys.argv[1] if len(sys.argv) > 1 else 'synthetic'
os.makedirs(OUT, exist_ok=True)
TMP = os.path.join(OUT, '_tmp')
os.makedirs(TMP, exist_ok=True)

LINES = {
    1: ("Welcome back to the channel. Today we are talking about how to plan a long form video "
        "from the first idea to the final upload. Most people skip the planning part and that is exactly "
        "why their editing takes forever. So let us start with the outline. Write down the three things "
        "your viewer should remember after watching. Everything else in the video must support those three points. "
        "If a section does not help, cut it before you even press record. Next, think about the hook. The first thirty seconds decide if people stay. Show the result first, then explain how you got there. Never start with a long introduction about yourself, nobody cares yet. Earn their attention, then tell your story. A good hook is a promise, and the rest of the video keeps that promise."),
    2: ("Okay, now the second part. Lighting. You do not need expensive lights to look good on camera. "
        "A big window and a white wall already give you soft light. Put the window in front of you, slightly to the side, "
        "and turn off the ceiling lights because they make the color look green. If you shoot at night, "
        "one soft box at forty five degrees is enough. Keep the background a little darker than your face. Now about the camera position. Put the lens at eye level, never below the chin. Leave a little space above the head and frame from the chest up for a talking video. If you have a second camera, place it at a wider angle so you can cut between them when you make a mistake. That is the whole trick behind smooth looking interviews."),
    3: ("Everything else in the video must support those three points. Let me say that again because it matters. "
        "Sound is more important than picture. People will watch a slightly soft image, but they will leave the moment "
        "the audio is hard to hear. Use a lavalier or a shotgun mic close to the speaker, record a backup, "
        "and always clap at the start of every take so the editor can find the sync point. Finally, label your files every day. Make one folder per shoot day, then one folder per card. Never rename clips inside the camera folder, because some editing apps need the original structure. Back up to two drives before you format any card, and only then start editing. Trust me, losing a full day of footage is not fun at all."),
    4: ("This part was recorded while the audio recorder was off, so the cameras must find each other. "
        "We are talking about thumbnails now. Use a big face, three words at most, and a strong color contrast. "
        "Test two versions with friends and pick the one they notice first. Do not copy the style of every big channel, "
        "find one look that people can recognize as yours from far away in the feed."),
    9: ("This is just b roll of the street outside, a bus passes by and somebody is laughing far away. "
        "Birds, a motorcycle, the sound of the city in the afternoon, nothing anybody says matters here at all, "
        "it is only for cutaways and texture between the talking parts of the episode."),
}


def sh(*args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def duration(path):
    out = subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                                   '-of', 'default=nw=1:nk=1', path])
    return float(out)


LEAD = 4.0
world_dur = {}
for take, text in LINES.items():
    aiff = os.path.join(TMP, f'speech{take}.aiff')
    sh('say', '-o', aiff, text)
    sp = duration(aiff)
    world = os.path.join(TMP, f'world{take}.wav')
    total = LEAD + sp + LEAD
    world_dur[take] = total
    # Speech placed LEAD seconds in, a clap at 2 s, a door knock near the end,
    # all over a low room tone.
    sh('ffmpeg', '-y', '-i', aiff,
       '-f', 'lavfi', '-i', f'anoisesrc=color=pink:amplitude=0.02:seed={take}:duration={total}',
       '-f', 'lavfi', '-i', 'sine=frequency=1800:duration=0.05',
       '-filter_complex',
       f'[0:a]aresample=48000,adelay={int(LEAD*1000)}:all=1,apad=whole_dur={total}[s];'
       f'[2:a]aresample=48000,volume=4,adelay=1000:all=1,apad=whole_dur={total}[c];'
       f'[1:a]aresample=48000[n];'
       f'[s][c][n]amix=inputs=3:normalize=0,atrim=0:{total}[out]',
       '-map', '[out]', '-ac', '1', '-ar', '48000', world)

# Each take happens later on the shoot day (world clock offsets per take).
TAKE_T0 = {1: 0.0, 2: 600.0, 3: 1300.0, 4: 1900.0, 9: 2600.0}
BASE_TS = 1764500000  # arbitrary epoch base for creation_time metadata

# Device windows per take: (file, take, start_in_world, end_in_world)
plans = {
    'audio': [('REC_T1.wav', 1, 0.4, None), ('REC_T2.wav', 2, 1.0, None), ('REC_T3.wav', 3, 0.7, None)],
    'master': [('MASTER_C001.mp4', 1, 3.2, -1.1), ('MASTER_C002.mp4', 2, 2.1, -2.0), ('MASTER_C003.mp4', 3, 4.37, -0.5),
               ('MASTER_C004.mp4', 4, 1.0, -1.0)],
    'sideA': [('A_0001.mp4', 1, 1.733, -3.0), ('A_0002.mp4', 2, 5.5, -1.0), ('A_0003.mp4', 3, 2.9, -2.2),
              ('A_0004.mp4', 4, 2.5, -0.5), ('A_0005.mp4', 9, 0.5, -0.5)],
    'sideB': [('B_CLIP01.mp4', 1, 6.05, -0.2), ('B_CLIP02.mp4', 2, 0.8, 25.0),
              ('B_CLIP03.mp4', 2, 28.3, -0.4), ('B_CLIP04.mp4', 3, 3.3, -3.0)],
}

# Mic colouring per device.
COLOUR = {
    'audio': 'highpass=f=80,volume=1.0',
    'master': 'highpass=f=200,lowpass=f=7000,aecho=0.8:0.6:35:0.3,volume=0.5',
    'sideA': 'highpass=f=300,lowpass=f=5000,aecho=0.8:0.5:60:0.35,volume=0.3',
    'sideB': 'highpass=f=250,lowpass=f=6000,aecho=0.8:0.7:90:0.4,volume=0.25',
}
NOISE = {'audio': 0.003, 'master': 0.02, 'sideA': 0.03, 'sideB': 0.04}
VIDEO = {'master': 'testsrc2', 'sideA': 'smptebars', 'sideB': 'testsrc'}

truth = {}
for device, items in plans.items():
    for i, (name, take, s, e) in enumerate(items):
        total = world_dur[take]
        end = total + e if (e is not None and e < 0) else (e if e is not None else total)
        dur = end - s
        out = os.path.join(OUT, name)
        tempo = 'atempo=1.00004,' if device == 'sideA' else ''  # mild clock drift
        filt = (f'[0:a]atrim={s}:{end},asetpts=PTS-STARTPTS,{tempo}{COLOUR[device]}[c];'
                f'[1:a]aresample=48000[n];[c][n]amix=inputs=2:normalize=0[a]')
        created = BASE_TS + TAKE_T0[take] + s
        meta = ['-metadata', 'creation_time=' + __import__('datetime').datetime.fromtimestamp(created, __import__('datetime').timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000000Z')]
        noise = ['-f', 'lavfi', '-i', f'anoisesrc=color=white:amplitude={NOISE[device]}:seed={hash(name) % 1000}:duration={dur}']
        world = os.path.join(TMP, f'world{take}.wav')
        if device == 'audio':
            sh('ffmpeg', '-y', '-i', world, *noise, '-filter_complex', filt, '-map', '[a]',
               '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s24le', *meta, out)
        else:
            sh('ffmpeg', '-y', '-i', world, *noise,
               '-f', 'lavfi', '-i', f'{VIDEO[device]}=size=640x360:rate=30000/1001:duration={dur}',
               '-filter_complex', filt, '-map', '2:v', '-map', '[a]',
               '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
               '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-shortest', *meta, out)
        truth[name] = {'device': device, 'take': take, 'world_start': TAKE_T0[take] + s, 'duration': dur}
        print(f'{name:18s} take {take}  start {s:7.3f}  dur {dur:6.1f}')

with open(os.path.join(OUT, 'truth.json'), 'w') as fh:
    json.dump(truth, fh, indent=2)
print('ok ->', OUT)
