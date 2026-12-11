#!/usr/bin/env bash
# Made handbook-scan.jpg, once (Git Bash on Windows with ffmpeg): ./handbook-scan.sh handbook-scan.jpg
F="fontfile='C\:/Windows/Fonts/times.ttf':fontcolor=black"
t() { printf "drawtext=%s:fontsize=%s:x=%s:y=%s:text='%s'," "$F" "$1" "$2" "$3" "$4"; }
row() { t 32 160 $1 "$2"; t 32 620 $1 "$3"; t 32 900 $1 "$4"; }
V="$(t 52 130 150 'Travel expense limits')$(t 32 130 260 'Receipts are required for every claim above 25 euros.')$(t 32 130 310 'Claims must be submitted within 30 days of the trip.')"
V="$V$(row 430 Item Domestic International)$(row 510 'Hotel per night' '140 EUR' '210 EUR')$(row 590 'Meals per day' '45 EUR' '65 EUR')$(row 670 'Taxi per trip' '30 EUR' '50 EUR')"
for y in 410 490 570 650 730; do V="${V}drawbox=x=130:y=$y:w=1000:h=2:color=black:t=fill,"; done
for x in 130 600 880 1130; do V="${V}drawbox=x=$x:y=410:w=2:h=322:color=black:t=fill,"; done
V="${V}rotate=0.008:fillcolor=0xF4F2EC,noise=alls=10:allf=t"
ffmpeg -y -loglevel error -f lavfi -i "color=c=0xF4F2EC:s=1240x1754" -vf "$V" -frames:v 1 -q:v 6 "$1"
