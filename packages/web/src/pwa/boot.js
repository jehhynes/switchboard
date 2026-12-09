(function () {
  var boot = document.getElementById('boot');
  var timer = setTimeout(fail, 8000);
  function fail() {
    if (!window.switchboardStarted && boot !== null) {
      clearTimeout(timer);
      boot.className = 'failed';
    }
  }
  // A stylesheet that fails is loaded once more in its place, which keeps the cascade's order; a second failure says the page is incomplete.
  function retry(link) {
    if (link.hasAttribute('data-retried')) {
      if (document.getElementById('incomplete') !== null) return;
      var note = document.createElement('div');
      note.id = 'incomplete';
      note.setAttribute('role', 'alert');
      note.textContent = 'The page did not load completely. ';
      var reload = document.createElement('button');
      reload.type = 'button';
      reload.textContent = 'Reload page';
      reload.addEventListener('click', function () { location.reload(); });
      note.appendChild(reload);
      document.body.appendChild(note);
      return;
    }
    var again = document.createElement('link');
    again.rel = 'stylesheet';
    again.href = link.getAttribute('href');
    again.setAttribute('data-retried', '');
    link.replaceWith(again);
  }
  window.addEventListener('error', function (event) {
    var target = event.target;
    if (target && target.tagName === 'SCRIPT') fail();
    if (target && target.tagName === 'LINK' && target.rel === 'stylesheet') retry(target);
  }, true);
  boot.querySelector('button').addEventListener('click', function () { location.reload(); });
})();
