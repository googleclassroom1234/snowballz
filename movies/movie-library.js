// Remote metadata only. Playback sources stay in the existing private backend.
(function () {
  'use strict';

  let pending;

  function load() {
    if (!pending) {
      pending = fetch('/media.json', { cache: 'no-cache' }).then(response => {
        if (!response.ok) throw new Error('Movie catalog unavailable');
        return response.json();
      }).then(data => {
        if (!Array.isArray(data.movies)) throw new Error('Invalid movie catalog');
        const ids = new Set();
        return data.movies.filter(movie => {
          if (!movie || movie.provider !== 'remote' || movie.playback || !/^[a-z0-9-]+$/.test(movie.id || '') ||
              typeof movie.title !== 'string' || !movie.title.trim() || ids.has(movie.id)) return false;
          ids.add(movie.id);
          return true;
        });
      }).catch(error => { pending = null; throw error; });
    }
    return pending;
  }

  function genres(movie) {
    const aliases = { Animated: 'Animation', 'Science Fiction': 'Sci-Fi' };
    const tags = movie.genres?.length ? movie.genres :
      (movie.category && !['Movies', 'TV Shows'].includes(movie.category) ? [movie.category] : ['Other']);
    return [...new Set(tags.map(tag => aliases[tag] || tag))];
  }

  function type(movie) {
    return movie.category === 'TV Shows' ? 'TV Shows' : 'Movies';
  }

  function matches(movie, query, category, mediaType) {
    const tags = genres(movie);
    const searchable = [movie.title, movie.category, ...(movie.genres || []), ...tags, movie.year].join(' ').toLowerCase();
    return (!query || searchable.includes(query.toLowerCase())) &&
      (!category || tags.includes(category)) && (!mediaType || type(movie) === mediaType);
  }

  function categories(movies) {
    return [...new Set(movies.flatMap(genres))];
  }

  function textPoster(movie) {
    const poster = document.createElement('span');
    poster.className = 'collection-poster';
    const category = document.createElement('span');
    category.className = 'collection-category';
    category.textContent = genres(movie).join(' · ');
    const name = document.createElement('span');
    name.className = 'collection-poster-title';
    name.textContent = movie.title;
    const play = document.createElement('span');
    play.className = 'collection-play';
    play.textContent = '▶';
    play.setAttribute('aria-hidden', 'true');
    poster.append(category, name, play);
    return poster;
  }

  function card(movie, onOpen) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'movie-card collection-card';
    button.setAttribute('aria-label', 'Watch ' + movie.title + (movie.year ? ' (' + movie.year + ')' : ''));
    const poster = movie.poster ? document.createElement('img') : textPoster(movie);
    if (movie.poster) {
      poster.className = 'movie-poster';
      poster.src = movie.poster;
      poster.alt = '';
      poster.width = 342;
      poster.height = 513;
      poster.loading = 'lazy';
      poster.decoding = 'async';
      poster.addEventListener('error', () => poster.replaceWith(textPoster(movie)), { once: true });
    }
    const play = document.createElement('span');
    play.className = 'movie-play-icon';
    play.setAttribute('aria-hidden', 'true');
    play.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="white"><polygon points="5,3 19,12 5,21"/></svg>';
    const info = document.createElement('span');
    info.className = 'movie-info';
    const title = document.createElement('span');
    title.className = 'movie-title';
    title.textContent = movie.title;
    const meta = document.createElement('span');
    meta.className = 'movie-meta';
    meta.textContent = (movie.provider === 'remote') ? [type(movie), movie.year, genres(movie)[0]].filter(Boolean).join(' · ') : 'Not available yet';
    info.append(title, meta);
    button.append(poster, play, info);
    button.addEventListener('click', () => onOpen(movie));
    return button;
  }

  window.GVMovieLibrary = { load, matches, categories, genres, type, card };
})();
