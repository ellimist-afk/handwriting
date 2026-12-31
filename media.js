/* Defer offscreen stills while preserving native playback and the gallery. */
(function () {
  'use strict';
  function show(video) {
    const path = video.dataset.hwPoster;
    if (path && !video.hasAttribute('poster')) video.poster = path;
    if (video.hasAttribute('data-first-frame') && video.readyState === 0) {
      video.preload = 'metadata';
    }
  }
  const videos = document.querySelectorAll('video[data-hw-poster], video[data-first-frame]');
  if ('IntersectionObserver' in window) {
    const next = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        next.unobserve(entry.target);
        show(entry.target);
      });
    }, { rootMargin: '180px 0px' });
    videos.forEach(function (video) { next.observe(video); });
  } else {
    videos.forEach(show);
  }

  function syncTarget() {
    if (location.hash === '#pdfs') {
      const tab = document.querySelector('#pdf:not(.cur) .pf-words button');
      if (tab) tab.click();
    }
    if (location.hash === '#obsidian-slides') {
      const slide = document.querySelector('#obsidian-slides a');
      if (!slide) return;
      slide.focus({preventScroll:true});
      slide.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    }
    if (location.hash === '#pdf-faq') {
      const faq = document.getElementById('pdf-faq');
      if (faq && faq.tagName === 'DETAILS') faq.open = true;
    }
  }
  window.addEventListener('hashchange', syncTarget);
  window.addEventListener('pageshow', function (e) { if (!e.persisted) syncTarget(); });
  document.addEventListener('click', function (event) {
    const link = event.target.closest('a.yes-link');
    if (link && link.getAttribute('href') === location.hash) requestAnimationFrame(syncTarget);
  });
})();