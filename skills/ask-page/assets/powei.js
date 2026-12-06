// 深淺色切換：引用就在右上角出現按鈕，選擇記在 localStorage；不引用頁面照樣跟系統走。
(function () {
  var KEY = 'pw-theme', root = document.documentElement;
  function get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function set(v) { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch (e) {} }
  function sysDark() { return matchMedia('(prefers-color-scheme: dark)').matches; }
  // 引用 powei.js 就代表頁面支援深色，沒選過時用 auto 跟系統走。
  function apply(v) { root.setAttribute('data-theme', v || 'auto'); }
  apply(get());
  function isDark() { var t = root.getAttribute('data-theme'); return t === 'auto' ? sysDark() : t === 'dark'; }
  function mount() {
    var b = document.createElement('button');
    b.className = 'pw-theme'; b.type = 'button';
    function label() { var d = isDark(); b.textContent = d ? '☀' : '☾'; b.title = b.ariaLabel = d ? '切換到淺色' : '切換到深色'; }
    b.onclick = function () {
      var next = isDark() ? 'light' : 'dark';
      // 切回和系統一樣時就清掉記錄，之後繼續跟系統走。
      if ((next === 'dark') === sysDark()) { set(null); apply(null); } else { set(next); apply(next); }
      label();
    };
    label(); document.body.appendChild(b);
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', mount) : mount();
})();
