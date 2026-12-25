/* On touch screens the first tap on a menu heading opens its list; the second follows it. */
if (window.matchMedia('(hover: none)').matches) {
  const headings = [...document.querySelectorAll('#menus li.top')].filter(item => item.querySelector('ul a') && !item.querySelector('#play'));
  document.addEventListener('click', event => {
    const link = event.target.closest('#menus li.top > a.tl');
    const item = link?.parentElement;
    const open = headings.includes(item) && !item.classList.contains('open');
    for (const other of headings) if (other !== item) other.classList.remove('open');
    if (open) { event.preventDefault(); item.classList.add('open'); link.focus(); }
  });
}
