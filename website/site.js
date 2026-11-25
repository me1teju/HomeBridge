// Hello Bheta website: the curly cord, the tabs, the working phones and the contact form.

// ---------- Curly phone cord between the two phones ----------
(function drawCord() {
  var path = document.getElementById('cordPath');
  if (!path) return;
  // Under the kiosk, sagging down, up to the parent phone (viewBox 600 x 640).
  var p0 = { x: 144, y: 530 }, p1 = { x: 300, y: 650 }, p2 = { x: 470, y: 540 };
  var loops = 9, radius = 13, steps = loops * 24, d = '';
  for (var i = 0; i <= steps; i++) {
    var s = i / steps;
    var x = (1 - s) * (1 - s) * p0.x + 2 * (1 - s) * s * p1.x + s * s * p2.x;
    var y = (1 - s) * (1 - s) * p0.y + 2 * (1 - s) * s * p1.y + s * s * p2.y;
    var dx = 2 * (1 - s) * (p1.x - p0.x) + 2 * s * (p2.x - p1.x);
    var dy = 2 * (1 - s) * (p1.y - p0.y) + 2 * s * (p2.y - p1.y);
    var len = Math.hypot(dx, dy); dx /= len; dy /= len;
    var t = s * loops * Math.PI * 2;
    var along = -radius * Math.sin(t), across = -radius * Math.cos(t) + radius;
    d += (i ? 'L' : 'M') + (x + dx * along - dy * across).toFixed(1) + ' ' + (y + dy * along + dx * across).toFixed(1);
  }
  path.setAttribute('d', d);
})();

// ---------- "Made for everyone on the call" tabs ----------
(function tabs() {
  var list = document.querySelector('[role="tablist"]'); if (!list) return;
  var tabs = Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'));
  function select(tab) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute('aria-selected', on);
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    });
    tab.focus();
  }
  list.addEventListener('click', function (e) { var t = e.target.closest('[role="tab"]'); if (t) select(t); });
  list.addEventListener('keydown', function (e) {
    var i = tabs.indexOf(document.activeElement);
    if (e.key === 'ArrowRight') select(tabs[(i + 1) % tabs.length]);
    if (e.key === 'ArrowLeft') select(tabs[(i - 1 + tabs.length) % tabs.length]);
  });
})();

// ---------- Working phones in the tabs ----------
(function demoPhones() {
  // Any button with data-show switches the screen it sits in to that view.
  function show(screen, name) {
    screen.dataset.screen = name;
    screen.querySelectorAll('.d-view').forEach(function (v) { v.hidden = v.dataset.view !== name; });
    screen.querySelectorAll('.d-tabs [data-show]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.show === name); });
    screen.scrollTop = 0;
  }
  document.querySelectorAll('.demo .screen').forEach(function (screen) {
    show(screen, screen.dataset.screen);
    screen.addEventListener('click', function (e) {
      var b = e.target.closest('[data-show]'); if (b) show(screen, b.dataset.show);
    });
  });

  // Admin app: tap a kiosk to switch it off or on; the counts follow.
  var kiosks = document.getElementById('kioskList');
  var stats = document.getElementById('kioskStats');
  if (kiosks && stats) kiosks.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', on);
    b.querySelector('.badge').textContent = on ? 'Active' : 'Switched off';
    var active = kiosks.querySelectorAll('[aria-pressed="true"]').length;
    stats.querySelector('[data-count="active"]').textContent = active;
    stats.querySelector('[data-count="off"]').textContent = kiosks.querySelectorAll('button').length - active;
  });

  // Admin app: search students by ID or name.
  var search = document.getElementById('studentSearch');
  if (search) search.addEventListener('input', function () {
    var q = search.value.trim().toLowerCase(), shown = 0;
    document.querySelectorAll('#studentList li').forEach(function (li) {
      var match = li.textContent.toLowerCase().indexOf(q) !== -1;
      li.hidden = !match; if (match) shown++;
    });
    document.getElementById('studentEmpty').hidden = shown > 0;
  });

  // Parent app: "Ask Ravi to call me".
  var callMe = document.getElementById('demoCallMe');
  if (callMe) callMe.addEventListener('click', function () {
    document.getElementById('demoCallMeOk').hidden = false;
  });
})();

// ---------- Contact form: opens the visitor's email app ----------
(function contactForm() {
  var form = document.getElementById('contactForm'); if (!form) return;
  var error = document.getElementById('formError');
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var v = function (n) { return form[n].value.trim(); };
    var missing = [];
    if (!v('college')) missing.push('the college or hostel name');
    if (!v('name')) missing.push('your name');
    if (!v('reach')) missing.push('a phone number or email');
    if (missing.length) { error.textContent = 'Please add ' + missing.join(', ') + '.'; error.hidden = false; return; }
    error.hidden = true;
    var subject = 'Hello Bheta pilot: ' + v('college') + (v('city') ? ', ' + v('city') : '');
    var body = 'College or hostel: ' + v('college') + '\nCity: ' + v('city') + '\nStudents in the hostel: ' + v('size') +
      '\nName: ' + v('name') + '\nPhone or email: ' + v('reach') + '\n';
    window.location.href = 'mailto:support@hellobheta.com?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  });
})();
