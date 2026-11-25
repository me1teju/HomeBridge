// Hello Bheta website: the "Who are you?" tabs, the little mock-ups and the contact form.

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

// ---------- "Who are you?" tabs ----------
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

// ---------- Mock-ups in the tabs ----------
(function mocks() {
  var kiosks = document.getElementById('kioskList');
  if (kiosks) kiosks.addEventListener('click', function (e) {
    var b = e.target.closest('.state'); if (!b) return;
    var on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', on);
    b.classList.toggle('on', on); b.classList.toggle('off', !on);
    b.textContent = on ? 'Online' : 'Off';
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
