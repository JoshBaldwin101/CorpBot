$ErrorActionPreference = "Stop"
$Remote = "josh@joshpi5.local"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$Archive = Join-Path $env:TEMP "corpbot-src.tgz"

Push-Location $Root
try {
  if (Test-Path $Archive) { Remove-Item $Archive }
  tar --exclude=node_modules --exclude=node --exclude=dist --exclude=.git --exclude=.env --exclude=*.secret --exclude=data --exclude=coverage -czf $Archive .
  $bad = tar -tzf $Archive | Select-String -Pattern '(^|/)node_modules/|(^|/)\.env$|\.secret$'
  if ($bad) {
    throw "Archive contains dependencies or secrets. Refusing to upload."
  }
}
finally {
  Pop-Location
}

scp $Archive "${Remote}:/tmp/corpbot-src.tgz"
ssh $Remote "if [ -d ~/corpbot/node ]; then rm -rf /tmp/corpbot-node; mv ~/corpbot/node /tmp/corpbot-node; fi; rm -rf ~/corpbot && mkdir -p ~/corpbot && tar -xzf /tmp/corpbot-src.tgz -C ~/corpbot && rm -f /tmp/corpbot-src.tgz && if [ -d /tmp/corpbot-node ]; then mv /tmp/corpbot-node ~/corpbot/node; fi && sh ~/corpbot/deploy/install-on-pi.sh"
Remove-Item $Archive
