// ═══════════════ MOVIES MODULE ═══════════════
// The restored remote catalog; no Drive titles or Drive playback paths.
(function() {
  let currentCategory = '';
  let currentType = '';
  let libraryRender = 0;
  let playerCloseTimer = null;
  let libraryOpen = 0;
  const library = window.GVMovieLibrary;
  delete window.GVMovieLibrary;
  let activeRemotePlayer = null;
  const remotePlayer = window.GVRemotePlayer;
  delete window.GVRemotePlayer;
  const librarySection = document.getElementById('movieLibrary');
  const catBar = document.getElementById('moviesCatBar');
  const search = document.getElementById('moviesSearch');

  // ── Skeletons ──
  function buildSkeletons(count) {
    return Array.from({length: count}, () =>
      `<div class="movie-skeleton">
        <div class="movie-skeleton-poster"></div>
        <div class="movie-skeleton-info">
          <div class="movie-skeleton-line"></div>
          <div class="movie-skeleton-line short"></div>
        </div>
      </div>`
    ).join('');
  }

  // A category row scrolls sideways; search and a picked category show a grid.
  function buildRow(title, movies, grid) {
    const row = document.createElement('section');
    row.className = 'movie-row';
    const head = document.createElement('div');
    head.className = 'movie-row-head';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const count = document.createElement('span');
    count.className = 'count-tag';
    count.textContent = movies.length;
    head.append(heading, count);
    const cards = document.createElement('div');
    cards.className = grid ? 'movie-scroll collection-grid' : 'movie-scroll';
    let shown = 0;
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'movie-player-back collection-more';
    function appendBatch() {
      const batch = movies.slice(shown, shown + 48);
      cards.append(...batch.map(movie => library.card(movie, () => openLibraryMovie(movie.id))));
      shown += batch.length;
      more.hidden = shown >= movies.length;
      more.textContent = 'Show more (' + shown + ' of ' + movies.length + ')';
    }
    more.addEventListener('click', appendBatch);
    appendBatch();
    row.append(head, cards, more);
    return row;
  }

  function renderCategories(movies) {
    if (!catBar.childElementCount) {
      catBar.replaceChildren(...['', ...library.categories(movies)].map(category => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'movies-cat-btn';
        button.dataset.category = category;
        button.textContent = category || 'All genres';
        return button;
      }));
      catBar.hidden = false;
    }
    for (const button of catBar.children) {
      const active = button.dataset.category === currentCategory;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  async function renderLibrary() {
    const render = ++libraryRender;
    const query = search.value.trim();
    if (!librarySection.childElementCount) {
      librarySection.innerHTML = `<section class="movie-row"><div class="movie-scroll">${buildSkeletons(8)}</div></section>`;
    }
    try {
      const all = await library.load();
      if (render !== libraryRender) return;
      renderCategories(all);
      const movies = all.filter(movie => library.matches(movie, query, currentCategory, currentType));
      if (!movies.length) {
        const message = document.createElement('p');
        message.className = 'collection-status';
        message.textContent = query ? 'No titles match “' + query + '”.' : 'No titles match these filters.';
        librarySection.replaceChildren(message);
      } else if (query) {
        librarySection.replaceChildren(buildRow('Results for “' + query + '”' + (currentCategory ? ' in ' + currentCategory : ''), movies, true));
      } else if (currentCategory) {
        librarySection.replaceChildren(buildRow(currentCategory, movies, true));
      } else {
        librarySection.replaceChildren(...library.categories(movies).map(category =>
          buildRow(category, movies.filter(movie => library.matches(movie, '', category)))));
      }
    } catch (error) {
      if (render !== libraryRender) return;
      const retry = document.createElement('button');
      retry.className = 'movie-player-back collection-retry';
      retry.type = 'button';
      retry.textContent = 'Couldn’t load the movies. Try again';
      retry.addEventListener('click', renderLibrary);
      librarySection.replaceChildren(retry);
    }
  }

  catBar.addEventListener('click', e => {
    const btn = e.target.closest('.movies-cat-btn');
    if (!btn) return;
    currentCategory = btn.dataset.category;
    renderLibrary();
  });
  document.getElementById('moviesTypeBar').addEventListener('click', e => {
    const button = e.target.closest('[data-type]');
    if (!button) return;
    currentType = button.dataset.type;
    for (const item of button.parentElement.children) {
      const active = item.dataset.type === currentType;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    }
    renderLibrary();
  });
  search.addEventListener('input', renderLibrary);

  const secMovies = document.getElementById('movies');
  function showSection() { secMovies.classList.add('visible'); renderLibrary(); }
  function hideSection() { location.assign('/library/'); }

  // ── Shared overlay refs ──
  const overlay       = document.getElementById('movieOverlay');
  const playerFrame   = document.getElementById('moviePlayerFrame');
  const playerSidebar = document.getElementById('moviePlayerSidebar');
  const playerTitle   = document.getElementById('moviePlayerTitle');
  const playerYear    = document.getElementById('moviePlayerYear');
  const focusButton = document.getElementById('moviePlayerFocus');
  const fullscreenButton = document.getElementById('moviePlayerFullscreen');
  fullscreenButton.hidden = !document.fullscreenEnabled;

  function clearPlayer() {
    playerFrame.replaceChildren();
    activeRemotePlayer?.destroy();
    activeRemotePlayer = null;
  }

  function setFocusView(enabled) {
    overlay.classList.toggle('is-focused', enabled);
    focusButton.setAttribute('aria-pressed', String(enabled));
    const label = enabled ? 'Show details' : 'Focus view';
    focusButton.setAttribute('aria-label', label);
    focusButton.title = label;
    focusButton.querySelector('span').textContent = label;
  }

  focusButton.addEventListener('click', () => setFocusView(!overlay.classList.contains('is-focused')));
  fullscreenButton.addEventListener('click', async () => {
    const notice = document.getElementById('cinemaNotice');
    if (notice) notice.textContent = '';
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await overlay.requestFullscreen();
    } catch (error) {
      setFocusView(false);
      if (notice) notice.textContent = 'Full screen is unavailable. You can use the video’s full-screen control instead.';
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const label = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
    fullscreenButton.setAttribute('aria-label', label);
    fullscreenButton.title = label;
    fullscreenButton.querySelector('span').textContent = label;
  });

  let playerReturnFocus = null;
  let playerBackground = [];
  function openOverlay() {
    if (!overlay.classList.contains('open')) {
      playerReturnFocus = document.activeElement;
      playerBackground = Array.from(document.body.children)
        .filter(element => element !== overlay && !['SCRIPT', 'STYLE'].includes(element.tagName))
        .map(element => ({ element, inert: element.inert }));
      playerBackground.forEach(({ element }) => { element.inert = true; });
    }
    clearTimeout(playerCloseTimer);
    overlay.classList.add('open');
    requestAnimationFrame(() => {
      overlay.classList.add('visible');
      document.getElementById('moviePlayerBack').focus();
    });
    document.body.style.overflow = 'hidden';
    document.body.classList.add('gv-in-game');
  }

  // ── Movie player ──
  async function openLibraryMovie(id, silent) {
    const opening = ++libraryOpen;
    if (!overlay.classList.contains('collection-player')) setFocusView(false);
    overlay.classList.add('collection-player');
    playerTitle.textContent = 'Loading…';
    playerYear.textContent = '';
    playerSidebar.replaceChildren();
    clearPlayer();
    openOverlay();
    if (!silent) history.pushState({page: 'movie', id: 'collection/' + id}, '', '/movie/collection/' + encodeURIComponent(GV.copy.slug(id)));
    const message = text => {
      const p = document.createElement('p');
      p.className = 'movie-resume';
      p.textContent = text;
      playerFrame.replaceChildren(p);
    };
    try {
      const catalog = await library.load();
      const movie = catalog.find(item => item.id === id || GV.copy.slug(item.id) === id);
      if (opening !== libraryOpen) return;
      if (!movie) {
        playerTitle.textContent = 'Movie unavailable';
        message('This movie is no longer in the collection. Choose another movie.');
        return;
      }
      playerTitle.textContent = movie.title;
      const title = document.createElement('h2');
      title.textContent = movie.title;
      const category = document.createElement('p');
      category.className = 'cinema-category';
      category.textContent = [movie.category || 'Movie', movie.year].filter(Boolean).join(' · ');
      const details = document.createElement('div');
      details.className = 'cinema-details';
      details.append(title, category);
      const help = document.createElement('details');
      help.className = 'cinema-help';
      const summary = document.createElement('summary');
      summary.textContent = 'Having trouble playing?';
      const helpText = document.createElement('p');
      helpText.textContent = 'Press play in the video to start. If it doesn’t load, try Reload video. A video that asks for access or reports a playback limit may be unavailable; choose another movie or try again later.';
      help.append(summary, helpText);
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'movie-player-back';
      retry.textContent = 'Reload video';
      retry.addEventListener('click', () => openLibraryMovie(id, true));
      const notice = document.createElement('p');
      notice.id = 'cinemaNotice';
      notice.className = 'cinema-notice';
      notice.setAttribute('role', 'status');
      playerSidebar.replaceChildren(details, retry, help, notice);
      if (movie.provider === 'remote') {
        helpText.textContent = 'Choose a server below the video. For shows, choose a season and episode. If a server does not play, try another. Playback behavior depends on the selected provider.';
        activeRemotePlayer = remotePlayer.create(movie);
        playerFrame.replaceChildren(activeRemotePlayer.element);
        playerSidebar.insertBefore(activeRemotePlayer.controls, help);
        retry.replaceWith(activeRemotePlayer.retry);
        return;
      }
      message('This title is not available. Choose another title.');
    } catch (error) {
      if (opening !== libraryOpen) return;
      playerTitle.textContent = 'Movie unavailable';
      message('The movie collection could not load. Go back and try again.');
    }
  }

  // ── Close ──
  function closeMoviePlayer(silent) {
    ++libraryOpen;
    if (document.fullscreenElement && overlay.contains(document.fullscreenElement)) document.exitFullscreen().catch(() => {});
    clearPlayer();
    overlay.classList.remove('visible');
    clearTimeout(playerCloseTimer);
    playerCloseTimer = setTimeout(() => {
      overlay.classList.remove('open');
      overlay.classList.remove('collection-player');
      setFocusView(false);
      playerFrame.innerHTML = '';
      document.body.style.overflow = '';
      document.body.classList.remove('gv-in-game');
      playerBackground.forEach(({ element, inert }) => { element.inert = inert; });
      playerBackground = [];
      if (playerReturnFocus?.isConnected) playerReturnFocus.focus();
      playerReturnFocus = null;
    }, 200);
    if (silent !== true) history.pushState({page: 'movies'}, '', '/movies/');
  }

  document.getElementById('moviePlayerBack').addEventListener('click', closeMoviePlayer);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !document.fullscreenElement && overlay.classList.contains('open')) closeMoviePlayer(); });

  // ── Routes ──
  // /movie/<id> and /movie/collection/<id> open a movie. The old /tv pages
  // are gone, so their links land on the movies.
  function route(fromHistory) {
    const p = location.pathname.replace(/\/$/, '');
    const movie = /^\/movie\/(?:collection\/)?([a-z0-9-]+)$/.exec(p);
    if (p === '/movie' || p === '/movies' || p === '/tv' || p.startsWith('/tv/')) {
      if (p.startsWith('/tv')) history.replaceState({page: 'movies'}, '', '/movies/');
      showSection(true);
      if (fromHistory) closeMoviePlayer(true);
    } else if (movie) {
      showSection(true);
      if (fromHistory) openLibraryMovie(movie[1], true);
      else setTimeout(() => openLibraryMovie(movie[1], true), 100);
    } else if (fromHistory && p === '') {
      hideSection(true);
      closeMoviePlayer(true);
    }
  }
  window.addEventListener('popstate', () => route(true));
  route(false);
})();
