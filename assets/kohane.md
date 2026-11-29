# KID's icons

Three icon sets, each with one job. They live here, next to the images they were cut from, because
the parameters below are the only record of how each was framed - and one of them was almost lost to a
misjudgement that this file exists to prevent.

| role | icon | source | used where |
| --- | --- | --- | --- |
| default | `kohane.ico` | `kohane!!!/122078052_p0+.png` | exe resource, taskbar, title bar |
| idle / rest | `kohane-sleepy.ico` | `workstation/src/KohaneStation/Assets/kohane-q-sleepy.png` | a state the app can switch to |
| alternate | `kohane-face.ico` | `workstation/src/KohaneStation/Assets/kohane-avatar.png` | the clearest read at 16 px |

## The default: "peek"

The character leans in from the lower right: the face sits low and right, the upper left is empty, and
only one segment of the red halo crosses the top edge. That framing was measured, not guessed.

```
source    kohane!!!/122078052_p0+.png   2500 x 2500   (the version with the red frame line removed)
window    1490 x 1490 at (113, 5)
result    assets/kohane.png             512 x 512
sha256    6d5028bd8eb9e8f4fe44b0b188903bb23cedbc23bc9f9f832699b6f620617da0
```

The red frame line that had to come off the source was at y 2..16 across the full width and at
x 307..319 down the right side; the halo is the red at x 78..90, y 24 and below, and it is the part
worth keeping. A window starting at y 5 clears the frame and keeps the halo's top arc.

**The mistake worth recording.** This was the first cut made from the 2500 source, and it was judged
wrong at the time: the eye coordinates had been computed against a 2048 square while the file is 2500,
so the framing looked off by eye. Two more versions were cut (`icon2`, `icon3`) with the halo kept
whole, and both were then taken as the answer. They were not. Comparing every candidate against the
frame finally chosen gives mean channel differences of 0.00 for this one and 56 to 87 for the rest -
the first cut was right and the two "corrections" were the wrong ones. Measure a candidate against the
chosen result before replacing it, not after.

## The idle: `kohane-sleepy`

Source is 256 x 256 already, white ground, whole figure in frame; no crop, only the seven-frame pack.
At 32 px the halo, the closed eyes and the odachi across the floor still read. At 16 px it survives as
a sitting silhouette, which is why it is not the default.

## The alternate: `kohane-face`

A head crop from the 320 x 320 avatar, chosen once for how clearly it reads at 16 and 32 px: hair,
halo and two eyes. Cut as `window 210 at (70, 50)` after first removing the avatar's own frame line
(`window 280 at (20, 20)`), then scaled to 280.

## How any of them becomes an .ico

Seven frames, PNG-compressed, at 16 / 24 / 32 / 48 / 64 / 128 / 256. PNG frames rather than BMP: they
are smaller and every Windows since Vista reads them. Ground is white, not transparent, because the
sources are drawings on white paper and inventing an alpha edge would be a different picture.

```
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($source)
$frames = foreach ($s in 16,24,32,48,64,128,256) {
  $b = New-Object System.Drawing.Bitmap($s,$s)
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode  = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::White)
  $g.DrawImage($img,0,0,$s,$s); $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $b.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png); $b.Dispose()
  ,@{ Size = $s; Data = $ms.ToArray() }
}
```

The container is the ordinary ICONDIR: a 6-byte header, one 16-byte entry per frame (width and height
as one byte each, 0 meaning 256, then bit depth 32, byte length, offset), then the payloads back to
back. Writing it by hand is shorter than finding a library that agrees about frame order.

## One operational note

The workstation's `Assets/kohane.ico` is written by the WinUI build and is often held open with a
shared read while something has it mapped. Writes and deletes are refused; **rename is not**. The
swap that worked was: rename the old file to `kohane.ico.old`, then rename the new one into place.

## Where the old attempts are

`D:/DaShaoHuo/cache/tmp` holds every preview from the rounds that produced these (`new-icon`,
`icon2`, `icon3`, `peek`, `peek2`, and the per-size frames). They are scratch and safe to delete; the
three sources above are not.
