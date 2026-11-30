param(
  [Parameter(Mandatory = $true)][string]$Source,
  [Parameter(Mandatory = $true)][string]$PngOutput,
  [Parameter(Mandatory = $true)][string]$IcoOutput
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

function New-ScaledPngBytes([System.Drawing.Bitmap]$source, [int]$size) {
  $target = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  try {
    $graphics = [System.Drawing.Graphics]::FromImage($target)
    try {
      $graphics.Clear([System.Drawing.Color]::Transparent)
      $graphics.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
      $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
      $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $graphics.DrawImage($source, 0, 0, $size, $size)
    } finally { $graphics.Dispose() }
    $stream = New-Object IO.MemoryStream
    try {
      $target.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
      return ,$stream.ToArray()
    } finally { $stream.Dispose() }
  } finally { $target.Dispose() }
}

$inputImage = [System.Drawing.Image]::FromFile((Resolve-Path -LiteralPath $Source))
try {
  $bitmap = New-Object System.Drawing.Bitmap($inputImage.Width, $inputImage.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  try {
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try { $graphics.DrawImage($inputImage, 0, 0, $inputImage.Width, $inputImage.Height) }
    finally { $graphics.Dispose() }

    $rect = New-Object System.Drawing.Rectangle(0, 0, $bitmap.Width, $bitmap.Height)
    $data = $bitmap.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadWrite, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try {
      $byteCount = [Math]::Abs($data.Stride) * $data.Height
      $pixels = New-Object byte[] $byteCount
      [Runtime.InteropServices.Marshal]::Copy($data.Scan0, $pixels, 0, $byteCount)
      for ($y = 0; $y -lt $data.Height; $y++) {
        for ($x = 0; $x -lt $data.Width; $x++) {
          $index = $y * $data.Stride + $x * 4
          $blue = [double]$pixels[$index]
          $green = [double]$pixels[$index + 1]
          $red = [double]$pixels[$index + 2]
          $originalAlpha = [double]$pixels[$index + 3]
          $dominance = $green - [Math]::Max($red, $blue)
          $strength = [Math]::Max(0, [Math]::Min(1, ($dominance - 12) / 125)) * [Math]::Max(0, [Math]::Min(1, ($green - 80) / 150))
          $alpha = [Math]::Min($originalAlpha, 255 * (1 - $strength))
          if ($strength -gt 0) {
            $green = [Math]::Max(0, $green - [Math]::Max(0, $dominance) * $strength * .95)
          }
          $pixels[$index + 1] = [byte][Math]::Round($green)
          $pixels[$index + 3] = [byte][Math]::Round($alpha)
        }
      }
      [Runtime.InteropServices.Marshal]::Copy($pixels, 0, $data.Scan0, $byteCount)
    } finally { $bitmap.UnlockBits($data) }

    $pngDirectory = Split-Path -Parent $PngOutput
    $icoDirectory = Split-Path -Parent $IcoOutput
    New-Item -ItemType Directory -Path $pngDirectory -Force | Out-Null
    New-Item -ItemType Directory -Path $icoDirectory -Force | Out-Null
    $bitmap.Save($PngOutput, [System.Drawing.Imaging.ImageFormat]::Png)

    $sizes = @(16, 24, 32, 48, 64, 128, 256)
    $images = @($sizes | ForEach-Object { New-ScaledPngBytes $bitmap $_ })
    $stream = [IO.File]::Open($IcoOutput, [IO.FileMode]::Create, [IO.FileAccess]::Write)
    $writer = New-Object IO.BinaryWriter($stream)
    try {
      $writer.Write([uint16]0)
      $writer.Write([uint16]1)
      $writer.Write([uint16]$sizes.Count)
      $offset = 6 + 16 * $sizes.Count
      for ($index = 0; $index -lt $sizes.Count; $index++) {
        $size = $sizes[$index]
        $writer.Write([byte]($(if ($size -eq 256) { 0 } else { $size })))
        $writer.Write([byte]($(if ($size -eq 256) { 0 } else { $size })))
        $writer.Write([byte]0)
        $writer.Write([byte]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([uint32]$images[$index].Length)
        $writer.Write([uint32]$offset)
        $offset += $images[$index].Length
      }
      foreach ($image in $images) { $writer.Write($image) }
    } finally {
      $writer.Dispose()
      $stream.Dispose()
    }
  } finally { $bitmap.Dispose() }
} finally { $inputImage.Dispose() }
