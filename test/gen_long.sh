#!/bin/bash
# Long continuous shoot (40 min of noise-like "speech" envelope) for speed and
# drift testing. Side A runs 41.7 ppm fast, made by exact resampling.
#   bash test/gen_long.sh /tmp/autosync-long && node test/check.js /tmp/autosync-long
set -e
OUT="${1:-long}"
mkdir -p "$OUT"
cd "$OUT"
ffmpeg -v error -y -f lavfi -i "anoisesrc=c=pink:a=0.5:seed=7:d=2400" -f lavfi -i "anoisesrc=c=brown:a=1:seed=11:d=2400" \
  -filter_complex "[1:a]lowpass=f=3,lowpass=f=3,aeval=abs(val(0))*8[e];[0:a][e]amultiply,highpass=f=200,lowpass=f=3500[w]" \
  -map "[w]" -ar 48000 -ac 1 world.wav
mk() { # name start end filter noise seed
  local d; d=$(echo "$3 - $2" | bc)
  ffmpeg -v error -y -i world.wav -f lavfi -i "anoisesrc=c=white:a=$5:seed=$6:d=$d" \
    -filter_complex "[0:a]atrim=$2:$3,asetpts=PTS-STARTPTS,$4[c];[c][1:a]amix=inputs=2:normalize=0" -ar 48000 -ac 2 "$1"
}
mk REC_A.wav 10 1210 "volume=1" 0.01 1 &
mk REC_B.wav 1220 2390 "volume=1" 0.01 2 &
mk M_01.m4a 15.25 1215 "lowpass=f=3000,volume=0.5" 0.03 3 &
mk M_02.m4a 1218.5 2395 "lowpass=f=3000,volume=0.5" 0.03 4 &
# Fast clock: asetrate only takes whole sample rates, so 48002 Hz = 41.67 ppm.
mk A_01.m4a 5.111 2290 "asetrate=48002,aresample=48000,aecho=0.8:0.6:50:0.3,volume=0.4" 0.04 5 &
mk B_01.m4a 30.7 800 "highpass=f=400,volume=0.3" 0.05 6 &
mk B_02.m4a 805.2 1600 "highpass=f=400,volume=0.3" 0.05 7 &
mk B_03.m4a 1601 2380 "highpass=f=400,volume=0.3" 0.05 8 &
wait
rm world.wav
cat > truth.json <<'JSON'
{"REC_A.wav":{"device":"audio","take":1,"world_start":10},"REC_B.wav":{"device":"audio","take":1,"world_start":1220},
"M_01.m4a":{"device":"master","take":1,"world_start":15.25},"M_02.m4a":{"device":"master","take":1,"world_start":1218.5},
"A_01.m4a":{"device":"sideA","take":1,"world_start":5.111,"drift_ppm":41.667},
"B_01.m4a":{"device":"sideB","take":1,"world_start":30.7},"B_02.m4a":{"device":"sideB","take":1,"world_start":805.2},"B_03.m4a":{"device":"sideB","take":1,"world_start":1601}}
JSON
echo "ok -> $OUT"
