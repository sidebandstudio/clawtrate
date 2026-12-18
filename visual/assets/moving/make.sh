#!/bin/sh
# The moving wallpapers the visual checks attach (#3353), made here from ffmpeg's own gradients
# and noise: no picture of anything or anyone. Run from this folder: sh make.sh
set -e
grad="gradients=s=640x360:d=6:r=24:speed=0.04:c0=0x14324a:c1=0x2f7f8f:c2=0xe9c46a:c3=0xd1495b:n=4"
ffmpeg -v error -y -f lavfi -i "$grad" -c:v libvpx-vp9 -b:v 300k -pix_fmt yuv420p -an loop.webm
# Under two seconds, over twenty, and past 1080p: each refused.
ffmpeg -v error -y -f lavfi -i "gradients=s=160x90:d=1:r=12" -c:v libvpx-vp9 -b:v 50k -pix_fmt yuv420p -an short.webm
ffmpeg -v error -y -f lavfi -i "gradients=s=160x90:d=22:r=6" -c:v libvpx-vp9 -b:v 20k -pix_fmt yuv420p -an long.webm
ffmpeg -v error -y -f lavfi -i "gradients=s=2560x1440:d=2:r=6" -c:v libvpx-vp9 -b:v 80k -pix_fmt yuv420p -an wide.webm
# An animated GIF and WebP of the same gradient, small and slow.
ffmpeg -v error -y -f lavfi -i "gradients=s=320x180:d=4:r=10:speed=0.06:c0=0x14324a:c1=0x2f7f8f:c2=0xe9c46a:c3=0xd1495b:n=4" \
  -vf "split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse" loop.gif
gif2webp -quiet -lossy -q 60 loop.gif -o loop.webp
# More than 300 frames, each tiny.
ffmpeg -v error -y -f lavfi -i "gradients=s=16x16:d=31:r=10" -vf "split[a][b];[a]palettegen=max_colors=16[p];[b][p]paletteuse" many.gif
# A still GIF and WebP of one frame of it: ordinary pictures, not moving wallpapers.
ffmpeg -v error -y -f lavfi -i "gradients=s=320x180:d=1:r=1:c0=0x14324a:c1=0x2f7f8f:c2=0xe9c46a:c3=0xd1495b:n=4" \
  -frames:v 1 -vf "split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse" still.gif
gif2webp -quiet -lossy -q 60 still.gif -o still.webp
