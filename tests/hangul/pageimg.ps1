# Render each document's pages with Hangul (CreatePageImage) into <OutDir>\<file name>\pNNN.gif and write pages.txt (total page count)
param([string[]]$Files, [string]$OutDir, [int]$MaxPages = 40, [int]$Dpi = 96)
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$hwp = New-Object -ComObject HWPFrame.HwpObject
try { $null = $hwp.RegisterModule('FilePathCheckDLL', 'FilePathCheckerModule') } catch {}
try { $hwp.XHwpWindows.Item(0).Visible = $false } catch {}
foreach ($f in $Files) {
  $name = [IO.Path]::GetFileName($f)
  $ok = $false
  try { $ok = $hwp.Open($f, '', 'forceopen:true;suspendpassword:true;versionwarning:false') } catch { "OPEN-EXC $name : $($_.Exception.Message)" }
  if ($ok) {
    $pages = $hwp.PageCount
    # the caret saved in the file may sit inside a table cell or text box: CreatePageImage then renders only that list. Go to the top of the body first.
    try { $null = $hwp.MovePos(2, 0, 0) } catch {}
    $dir = Join-Path $OutDir $name
    $null = New-Item -ItemType Directory -Force $dir
    $n = [Math]::Min($pages, $MaxPages); $made = 0
    for ($p = 0; $p -lt $n; $p++) {
      $img = Join-Path $dir ('p{0:d3}.gif' -f ($p + 1))
      # the first write of a session waits on the file-access dialog and the calls right after it can fail: retry
      for ($try = 0; $try -lt 4; $try++) {
        $r = $false
        try { $r = $hwp.CreatePageImage($img, $p, $Dpi, 24, 'gif') } catch {}
        if ($r -and (Test-Path -LiteralPath $img)) { $made++; break }
        Start-Sleep -Milliseconds 700
      }
    }
    "$pages" | Out-File (Join-Path $dir 'pages.txt') -Encoding ascii
    $dim = ''
    try { $b = [IO.File]::ReadAllBytes((Join-Path $dir 'p001.gif')); $dim = "$([BitConverter]::ToUInt16($b, 6))x$([BitConverter]::ToUInt16($b, 8))" } catch {}
    "OK  $name pages=$pages images=$made dim=$dim"
  } else { "FAIL $name" }
  try { $null = $hwp.Clear(1) } catch {}
}
try { $hwp.Quit() } catch {}
