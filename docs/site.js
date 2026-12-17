// OpenTex download site. This file:
//  - points the Download buttons at the right file for this computer, and shows the next steps after a click;
//  - draws the small pixel pictures (each [data-px] element) from the maps below;
//  - hosts two of OpenTex's own plugins, unchanged: Writing Garden runs in this page (garden.js, loaded
//    after this file) and Forest Timer in a sandboxed frame, as in the app. Their code is copied from
//    plugins/ in the repository; to update them, copy plugins/writing-garden/garden.js and
//    plugins/forest-timer/{index.html,forest.js} plus plugins/opentex-sdk.js into docs/plugins/ again.
;(function () {
  'use strict'
  var $ = function (id) { return document.getElementById(id) }

  // ---------- Pixel pictures ----------
  // One character per pixel; '.' is empty. Colours are classes in style.css (.px-k is the ink colour, and so on).
  var SPRITES = {
    arrow: ['...ccc...', '...ccc...', '...ccc...', '...ccc...', 'ccccccccc', '.ccccccc.', '..ccccc..', '...ccc...', '....c....', '.........', 'ccccccccc'],
    right: ['....c..', '....cc.', 'ccccccc', '....cc.', '....c..'],
    mail: ['ccccccccccc', 'cc.......cc', 'c.c.....c.c', 'c..c...c..c', 'c...c.c...c', 'c....c....c', 'c.........c', 'c.........c', 'ccccccccccc'],
    laptop: [
      '..kkkkkkkkkkkk..', '..kbbbbbbbbbbk..', '..kbbbbyyybbbk..', '..kbbbybbbybbk..', '..kbbbybbbybbk..',
      '..kbbYyyyyyybk..', '..kbbyyykyyybk..', '..kbbyyykyyybk..', '..kbbyyyyyyybk..', '..kbbbbbbbbbbk..',
      '..kkkkkkkkkkkk..', '.kPPPPPPPPPPPPk.', 'kPPmPmPmPmPmPPPk', 'kkkkkkkkkkkkkkkk'
    ],
    check: [
      'kkkkkkkkk...', 'kpppppppkk..', 'kpppppppkpk.', 'kpppppppkkkk', 'kpmmmmmmmppk', 'kppppppppppk',
      'kpmmmmmppppk', 'kppppppppppk', 'kpmmmmmmmppk', 'kppppppppgpk', 'kpppppppggpk', 'kpgppppggppk',
      'kpggppggpppk', 'kppggggppppk', 'kpppggpppppk', 'kkkkkkkkkkkk'
    ],
    pot: [
      '....rrr.....', '...rrorr....', '....rrr.....', '.....g......', '..l..g..l...', '...llgll....',
      '.....g......', '..tttttttt..', '..TTTTTTTT..', '...tttttt...', '...tttttt...', '....tttt....'
    ],
    sprout: ['..ll.....ll.', '.llll...llll', '..llll.llll.', '....llgll...', '......g.....', '......g.....', '.TTTTTTTTTT.', 'TTtTTTTTtTTT'],
    word: [
      'kkkkkkkkk...', 'kpppppppkk..', 'kpppppppkpk.', 'kpppppppkkkk', 'kppppppppppk', 'kpbpppppbppk', 'kpbpppppbppk',
      'kpbppbppbppk', 'kpbpbpbpbppk', 'kppbpppbpppk', 'kppppppppppk', 'kpmmmmmmmppk', 'kppppppppppk', 'kkkkkkkkkkkk'
    ],
    key: ['.yyyy.........', 'yY..yy........', 'y....yyyyyyyyy', 'yy..yy....y.yy', '.yyyy.......y.'],
    tex: ['kkk...k.k', '.k....k.k', '.k.kkk.k.', '.k.k..k.k', '.k.kk.k.k', '...k.....', '...kkk...'],
    stack: [
      '...yyyyyyyyyyyyy...', '..yYYYYYYYYYYYYpy..', '..yyyyyyyyyyyyyyy..',
      '.ggggggggggggggggg.', '.gGGGGGGGGGGGGGGpg.', '.ggggggggggggggggg.',
      'bbbbbbbbbbbbbbbbbbb', 'bBBBBBBBBBBBBBBBBpb', 'bbbbbbbbbbbbbbbbbbb', 'kkkkkkkkkkkkkkkkkkk'
    ],
    books: ['aaa......', 'aaa...ggg', 'pppbbbggg', 'aaabbbppp', 'aaapppggg', 'aaabbbggg', 'aaabbbggg', 'aaabbbggg', 'aaabbbggg', 'ppppppppp', 'aaabbbggg', 'kkkkkkkkk']
  }
  function svg(rows, s) {
    var w = rows[0].length
    var out = ''
    rows.forEach(function (r, y) {
      for (var x = 0; x < w; ) {
        var c = r[x]
        var x0 = x
        while (x < w && r[x] === c) x++
        if (c !== '.') out += '<rect x="' + x0 + '" y="' + y + '" width="' + (x - x0) + '" height="1" class="px-' + c + '"/>'
      }
    })
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + rows.length + '" width="' + w * s + '" height="' + rows.length * s + '" shape-rendering="crispEdges" aria-hidden="true" focusable="false">' + out + '</svg>'
  }
  function drawPixels(root) {
    root.querySelectorAll('[data-px]').forEach(function (el) {
      var rows = SPRITES[el.getAttribute('data-px')]
      if (rows) el.innerHTML = svg(rows, Number(el.getAttribute('data-scale')) || 3)
    })
  }
  drawPixels(document)

  // ---------- Download for this computer ----------
  var base = 'https://github.com/AustinHouston/OpenTex/releases/latest/download/'
  var FILE = {
    silicon: base + 'OpenTex-mac-apple-silicon.dmg',
    intel: base + 'OpenTex-mac-intel.dmg',
    win: base + 'OpenTex-windows-setup.exe',
    portable: base + 'OpenTex-windows-portable.zip',
    linux: base + 'OpenTex-linux.AppImage'
  }
  var link = function (href, text) { return '<a href="' + href + '">' + text + '</a>' }
  var macLinks = 'Mac (' + link(FILE.silicon, 'Apple silicon') + ' or ' + link(FILE.intel, 'Intel') + ')'
  var ua = navigator.userAgent
  var iPad = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1
  var phone = /iPhone|iPad|iPod|Android/i.test(ua) || iPad
  var kind = phone ? 'phone' : /Mac/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'win' : /Linux|X11/.test(ua) && !/CrOS/.test(ua) ? 'linux' : 'other'
  var href = null
  var label = null
  var alt = ''

  function macFor(chip) {
    // chip: 'arm', 'x86' or null when the browser can't tell (Safari). Most Macs are Apple silicon.
    if (chip === 'x86') {
      href = FILE.intel
      label = 'Download for Mac (Intel)'
      alt = link(FILE.silicon, 'Apple silicon Mac?') + ' &middot; also for ' + link(FILE.win, 'Windows') + ' and ' + link(FILE.linux, 'Linux')
    } else {
      href = FILE.silicon
      label = 'Download for Mac (Apple silicon)'
      alt = link(FILE.intel, 'Intel Mac?') + ' ' + link('#mac', 'How to tell') + ' &middot; also for ' + link(FILE.win, 'Windows') + ' and ' + link(FILE.linux, 'Linux')
    }
  }
  if (kind === 'mac') {
    macFor(null)
    // Chrome and Edge can say which chip this Mac has; update the buttons when they answer.
    if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
      navigator.userAgentData.getHighEntropyValues(['architecture']).then(function (v) {
        macFor(v.architecture === 'x86' ? 'x86' : v.architecture === 'arm' ? 'arm' : null)
        apply()
      }).catch(function () {})
    }
  } else if (kind === 'win') {
    href = FILE.win
    label = 'Download for Windows'
    alt = link(FILE.portable, 'Portable version (no install)') + ' &middot; also for ' + macLinks + ' and ' + link(FILE.linux, 'Linux')
  } else if (kind === 'linux') {
    href = FILE.linux
    label = 'Download for Linux'
    alt = 'For 64-bit Intel and AMD. Also for ' + macLinks + ' and ' + link(FILE.win, 'Windows')
  } else if (kind === 'phone') {
    href = '#get'
    label = 'Send yourself the link'
    alt = 'OpenTex is for Mac, Windows and Linux computers. Or download now for ' + macLinks + ', ' + link(FILE.win, 'Windows') + ' or ' + link(FILE.linux, 'Linux') + '.'
  } else {
    alt = 'For ' + macLinks + ', ' + link(FILE.win, 'Windows') + ', ' + link(FILE.portable, 'Windows portable') + ' or ' + link(FILE.linux, 'Linux') + '.'
  }
  function apply() {
    document.querySelectorAll('.dl-main').forEach(function (btn) {
      if (href) {
        btn.href = href
        btn.querySelector('.label').textContent = label
      }
      // on a phone the button sends the link, so it shows an envelope, not a download arrow
      var px = btn.querySelector('.px')
      if (kind === 'phone' && px && px.getAttribute('data-px') !== 'mail') {
        px.setAttribute('data-px', 'mail')
        drawPixels(btn)
      }
    })
    document.querySelectorAll('.dl-alt').forEach(function (el) { el.innerHTML = alt })
  }
  apply()

  function shareLink(btn) {
    var url = location.origin + location.pathname
    var done = function (text) {
      var l = btn.querySelector('.label')
      l.textContent = text
      setTimeout(function () { l.textContent = label }, 2500)
    }
    if (navigator.share) navigator.share({ title: 'OpenTex', text: 'OpenTex, a LaTeX editor for Mac, Windows and Linux', url: url }).catch(function () {})
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { done('Link copied') }, function () { done(url) })
    else location.href = 'mailto:?subject=OpenTex&body=' + encodeURIComponent(url)
  }

  // After a download starts from page 1, show what happens next, in the same box.
  var SK_RIGHT = '<span class="px arrow" data-px="right" data-scale="2"></span>'
  var NEXT = {
    mac: function (what) {
      return '<h3>Downloading OpenTex for ' + what + '. <b>Next, three steps:</b></h3><ol>' +
        '<li><div class="sk" aria-hidden="true"><b>OpenTex.dmg</b><div class="row split"><span class="file">OpenTex</span>' + SK_RIGHT + '<span class="file">Applications</span></div></div>Open the .dmg and drag OpenTex into Applications, or to your Desktop if that isn’t allowed.</li>' +
        '<li><div class="sk" aria-hidden="true"><b>“OpenTex” Not Opened</b><div class="row"><i>Move to Trash</i><i class="on">Done</i></div></div>Open OpenTex. macOS says it can’t verify the developer: click <b>Done</b>.</li>' +
        '<li><div class="sk" aria-hidden="true"><b>Privacy &amp; Security</b>“OpenTex” was blocked to protect your Mac.<div class="row"><i class="on">Open Anyway</i></div></div>In <b>System Settings → Privacy &amp; Security</b>, click <b>Open Anyway</b>. Only the first time.</li>' +
        '</ol><p class="why">Why the prompt? OpenTex isn’t signed by Apple yet, so macOS asks you to confirm it once. More help, for macOS 14 and work computers too: <a href="#mac">Install, p.&nbsp;6</a>.</p>'
    },
    win: function () {
      return '<h3>Downloading OpenTex for Windows. <b>Next, two steps:</b></h3><ol style="--steps:2">' +
        '<li><div class="sk" aria-hidden="true"><b>Downloads</b><span class="file">OpenTex-windows-setup.exe</span></div>Double-click <b>OpenTex-windows-setup.exe</b>. It installs just for you, with no admin prompt.</li>' +
        '<li><div class="sk smart" aria-hidden="true"><b>Windows protected your PC</b><div class="row split"><i class="link">More info</i><i class="on">Run anyway</i></div></div>If Windows says <i>Windows protected your PC</i>, click <b>More info</b>, then <b>Run anyway</b>.</li>' +
        '</ol><p class="why">Why the prompt? OpenTex isn’t signed by Microsoft yet, so Windows asks you to confirm it once. Installer blocked? Use the <a href="#windows">portable version, p.&nbsp;6</a>.</p>'
    },
    portable: function () {
      return '<h3>Downloading the portable version for Windows. <b>Next, two steps:</b></h3><ol style="--steps:2">' +
        '<li>Right-click the zip, choose <b>Properties</b>, tick <b>Unblock</b> and click <b>OK</b>.</li>' +
        '<li>Choose <b>Extract All</b>, then double-click <b>OpenTex.exe</b>. Nothing is installed.</li>' +
        '</ol><p class="why">More help: <a href="#windows">Install, p.&nbsp;6</a>.</p>'
    },
    linux: function () {
      return '<h3>Downloading OpenTex for Linux. <b>Next, two steps:</b></h3><ol style="--steps:2">' +
        '<li>Make <b>OpenTex-linux.AppImage</b> executable: right-click it, choose <b>Properties → Permissions</b> and tick <b>Allow executing file as program</b>. Or run <code>chmod +x OpenTex-linux.AppImage</code>.</li>' +
        '<li>Double-click it. Nothing is installed, so keep the file somewhere like your home folder.</li>' +
        '</ol><p class="why">More help: <a href="#linux">Install, p.&nbsp;6</a>.</p>'
    }
  }
  var get = $('get')
  var next = $('next')
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a')
    if (!a) return
    if (a.classList.contains('dl-main') && kind === 'phone') {
      e.preventDefault()
      shareLink(a)
      return
    }
    if (!get || !get.contains(a) || a.href.indexOf(base) !== 0) return
    var file = a.href.slice(base.length)
    var html = /\.dmg$/.test(file) ? NEXT.mac(/intel/.test(file) ? 'Mac (Intel)' : 'Mac (Apple silicon)') : /\.AppImage$/.test(file) ? NEXT.linux() : /portable/.test(file) ? NEXT.portable() : NEXT.win()
    next.innerHTML = html
    drawPixels(next)
  })

  var band = document.querySelector('.band')
  var onScroll = function () { band.classList.toggle('scrolled', window.scrollY > 8) }
  addEventListener('scroll', onScroll, { passive: true })
  onScroll()

  // ---------- Plugin host ----------
  var dark = matchMedia('(prefers-color-scheme: dark)')
  var css = function (name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() }
  function theme() {
    return {
      name: 'Sepia',
      dark: dark.matches,
      colors: { bg: css('--bg'), panel: css('--panel'), panelAlt: css('--panel-alt'), border: css('--border'), text: css('--text'), muted: css('--muted'), accent: css('--accent'), accentText: css('--accent-text') },
      syntax: {}
    }
  }

  // Writing Garden, in this page. In OpenTex it grows with the words you write; here it is told how
  // many of this page's words are above the bottom of the window, so it blooms by the end.
  var pages = document.querySelector('.pages')
  var total = (pages.innerText.match(/[\w’'-]+/g) || []).length
  var goal = Math.max(200, Math.round(total / 1.55)) // full bloom (growth 1.35) at about 1.49 goals
  var themeFns = []
  var contextFns = []
  var context = { project: 'example-paper', file: 'main.tex', words: 0 }
  var pad2 = function (n) { return String(n).padStart(2, '0') }
  var dayAgo = function (n) {
    var d = new Date()
    d.setDate(d.getDate() - n)
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  }
  function gardenSeed() {
    // A made-up week on the shelf (the caption says so); sunflower and cactus already unlocked, so no notes pop up.
    var days = {}
    var shelf = [[1, 0.9, 'tulip:2'], [2, 0.45, 'leafy:1'], [3, 1.25, 'leafy:4'], [5, 0.3, 'tulip:0'], [6, 1.1, 'sunflower:0']]
    shelf.forEach(function (s) { days[dayAgo(s[0])] = { 'example-paper': { n: Math.round(goal * s[1]), sp: s[2] } } })
    return { v: 1, days: days, goal: goal, unlocked: { sunflower: dayAgo(6), cactus: dayAgo(6) }, finished: {}, base: {} }
  }
  window.OpenTex = {
    onTheme: function (fn) {
      themeFns.push(fn)
      fn(theme())
    },
    onContext: function (fn) {
      contextFns.push(fn)
      // First a count of nothing, then where the reader is: the garden only grows from changes.
      fn({ project: context.project, file: context.file, words: 0 })
      fn(context)
    },
    onActivity: function () {},
    onDocument: function () {},
    storage: {
      get: function (key) { return Promise.resolve(key === 'garden' ? gardenSeed() : null) },
      set: function () {}
    },
    notify: function () {},
    highlight: function () {},
    goTo: function () {}
  }

  var STAGES = [[1.35, 'in full bloom'], [1, 'in bloom'], [0.75, 'budding'], [0.4, 'a young plant'], [0.15, 'a seedling'], [0.000001, 'a sprout'], [0, 'a seed']]
  var readout = $('readout')
  function wordsRead() {
    var max = document.documentElement.scrollHeight - innerHeight
    var p = max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 1
    return Math.round((p * total) / 10) * 10 // whole tens, so the garden redraws in small steps
  }
  function showCount(n) {
    if (!readout) return
    if (!n) {
      readout.textContent = 'none yet, so it’s still a seed'
      return
    }
    var g = Math.min(1.6, Math.pow(n / goal, 0.75))
    var stage = STAGES.find(function (s) { return g >= s[0] })[1]
    readout.innerHTML = '<b>' + n.toLocaleString('en') + '</b> words so far, and it’s ' + stage
  }
  var lastWords = -1
  function feed() {
    var n = wordsRead()
    if (n === lastWords) return
    lastWords = n
    context = { project: 'example-paper', file: 'main.tex', words: n }
    contextFns.forEach(function (fn) { fn(context) })
    showCount(n)
  }
  context.words = wordsRead()
  lastWords = context.words
  showCount(context.words)

  // Wide windows keep the garden in the right-hand rail, where it stays in view; narrower ones keep
  // it on page 1 and show the same picture again at the end.
  var wide = matchMedia('(min-width: 1180px)')
  var plate = $('garden-plate')
  var slot = $('slot-p1')
  var rail = $('rail')
  function place() {
    if (wide.matches) rail.appendChild(plate)
    else slot.appendChild(plate)
    slot.hidden = wide.matches
  }
  place()
  wide.addEventListener('change', place)

  var src = $('garden')
  var end = $('garden-end')
  var endShown = false
  var mirrorTimer = 0
  function mirror() {
    if (wide.matches || !endShown || !src.width) return
    if (end.width !== src.width || end.height !== src.height) {
      end.width = src.width
      end.height = src.height
    }
    end.style.width = src.style.width
    end.style.height = src.style.height
    var c = end.getContext('2d')
    c.clearRect(0, 0, end.width, end.height)
    c.drawImage(src, 0, 0)
  }
  if (end && 'IntersectionObserver' in window) {
    new IntersectionObserver(function (es) {
      endShown = es[es.length - 1].isIntersecting
      clearInterval(mirrorTimer)
      if (endShown) {
        mirror()
        mirrorTimer = setInterval(mirror, 250) // catches the plugin's short growing animation
      }
    }).observe(end)
  }

  var ticking = false
  addEventListener('scroll', function () {
    if (ticking) return
    ticking = true
    requestAnimationFrame(function () {
      ticking = false
      feed()
      mirror()
    })
  }, { passive: true })
  addEventListener('resize', feed)

  // Forest Timer, in a sandboxed frame that gets only the plugin messages, as in OpenTex.
  var frames = Array.prototype.slice.call(document.querySelectorAll('iframe[src^="plugins/"]'))
  var store = {
    // Two finished sessions, made up (the caption says so), so the forest has started to grow.
    state: { phase: 'focus', done: 2, running: false, endsAt: 0, remaining: 25 * 60e3, phaseStart: Date.now(), today: 2, day: new Date().toDateString() }
  }
  var post = function (f, msg) {
    msg.__opentex = true
    if (f.contentWindow) f.contentWindow.postMessage(msg, '*')
  }
  addEventListener('message', function (e) {
    var m = e.data
    if (!m || !m.__opentex) return
    var f = frames.find(function (fr) { return fr.contentWindow === e.source })
    if (!f) return
    if (m.type === 'ready') {
      post(f, { type: 'theme', theme: theme() })
      post(f, { type: 'context', context: { project: 'example-paper', file: 'main.tex', words: 0 } })
    } else if (m.type === 'storage:get') {
      post(f, { type: 'reply', id: m.id, value: Object.prototype.hasOwnProperty.call(store, m.key) ? store[m.key] : null })
    } else if (m.type === 'storage:set') {
      store[m.key] = m.value
    }
  })

  dark.addEventListener('change', function () {
    var t = theme()
    themeFns.forEach(function (fn) { fn(t) })
    frames.forEach(function (f) { post(f, { type: 'theme', theme: t }) })
  })
})()
