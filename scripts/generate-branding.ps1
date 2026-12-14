Add-Type -AssemblyName System.Drawing
function New-Art([int]$w,[int]$h,[bool]$rounded) {
 $b = New-Object Drawing.Bitmap($w,$h)
 $g = [Drawing.Graphics]::FromImage($b)
 $g.SmoothingMode = 'AntiAlias'
 $g.Clear([Drawing.Color]::Transparent)
 $black = New-Object Drawing.SolidBrush([Drawing.Color]::FromArgb(16,17,19))
 $gold = [Drawing.ColorTranslator]::FromHtml('#D2B88C')
 $size = [Math]::Min($w,$h)
 if ($rounded) {
  $p = New-Object Drawing.Drawing2D.GraphicsPath
  $r = [int]($size*0.22)
  $inset = 0.5
  $right = $w-$r-$inset; $bottom = $h-$r-$inset
  $p.AddArc([single]$inset,[single]$inset,[single]$r,[single]$r,180,90); $p.AddArc([single]$right,[single]$inset,[single]$r,[single]$r,270,90); $p.AddArc([single]$right,[single]$bottom,[single]$r,[single]$r,0,90); $p.AddArc([single]$inset,[single]$bottom,[single]$r,[single]$r,90,90); $p.CloseFigure(); $g.FillPath($black,$p); $p.Dispose()
 } else { $g.FillRectangle($black,0,0,$w,$h) }
 $s = $size * 0.64
 if ($rounded) { $s = $size * 0.76 }
 $x = ($w-$s)/2; $y = ($h-$s)/2
 $pen = New-Object Drawing.Pen($gold,($s*0.035))
 $g.DrawRectangle($pen,[single]$x,[single]$y,[single]$s,[single]$s)
 $pen.Width = $s*0.075
 $g.DrawLines($pen,[Drawing.PointF[]]@([Drawing.PointF]::new(($x+$s*.26),($y+$s*.25)),[Drawing.PointF]::new(($x+$s*.5),($y+$s*.75)),[Drawing.PointF]::new(($x+$s*.74),($y+$s*.25))))
 $brush = New-Object Drawing.SolidBrush($gold)
 foreach ($i in 0..3) { foreach ($side in @(.075,.835)) { $g.FillRectangle($brush,[single]($x+$s*$side),[single]($y+$s*(.115+.22*$i)),[single]($s*.09),[single]($s*.11)) } }
 $brush.Dispose(); $pen.Dispose(); $black.Dispose(); $g.Dispose()
 return $b
}
$root = Join-Path $PSScriptRoot '..'
$frames = @()
foreach ($n in @(16,24,32,48,64,128,256)) {
 $b = New-Art $n $n $true
 $m = New-Object IO.MemoryStream
 $b.Save($m,[Drawing.Imaging.ImageFormat]::Png)
 $frames += ,@($n,$m.ToArray())
 $m.Dispose(); $b.Dispose()
}
$f = [IO.File]::Create((Join-Path $root 'build/icon.ico'))
$bw = New-Object IO.BinaryWriter($f)
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$frames.Count)
$offset = 6+16*$frames.Count
foreach ($frame in $frames) { $n=$frame[0]; $data=$frame[1]; $bw.Write([byte]($n%256)); $bw.Write([byte]($n%256)); $bw.Write([byte]0); $bw.Write([byte]0); $bw.Write([uint16]1); $bw.Write([uint16]32); $bw.Write([uint32]$data.Length); $bw.Write([uint32]$offset); $offset += $data.Length }
foreach ($frame in $frames) { $bw.Write([byte[]]$frame[1]) }
$bw.Dispose()
foreach ($item in @(@('installer-sidebar.bmp',164,314),@('installer-header.bmp',150,57))) { $b=New-Art $item[1] $item[2] $false; $b.Save((Join-Path $root ('build/'+$item[0])),[Drawing.Imaging.ImageFormat]::Bmp); $b.Dispose() }
