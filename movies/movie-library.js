
(function () {
  'use strict';

  let pending = null;

  // Load the catalog relative to movies.html / the current page.
  function load() {
    if (!pending) {
      pending = fetch('./media.json', {
        cache: 'no-cache'
      })
        .then(response => {
          if (!response.ok) {
            throw new Error(
              'Movie catalog unavailable: HTTP ' + response.status
            );
          }
          return response.json();
        })
        .then(data => {
          if (!data || !Array.isArray(data.movies)) {
            throw new Error('Invalid media.json: missing movies array');
          }

          const ids = new Set();

          const movies = data.movies.filter(movie => {
            if (
              !movie ||
              typeof movie !== 'object' ||
              movie.provider !== 'remote' ||
              movie.playback ||
              !/^[a-z0-9-]+$/.test(movie.id || '') ||
              typeof movie.title !== 'string' ||
              !movie.title.trim() ||
              ids.has(movie.id)
            ) {
              return false;
            }

            ids.add(movie.id);
            return true;
          });

          console.log(
            '[Snowballz Movies] Loaded ' + movies.length +
            ' of ' + data.movies.length + ' catalog entries.'
          );

          return movies;
        })
        .catch(error => {
          pending = null;
          console.error('[Snowballz Movies]', error);
          throw error;
        });
    }

    return pending;
  }

  function genres(movie) {
    const aliases = {
      Animated: 'Animation',
      'Science Fiction': 'Sci-Fi'
    };

    const tags = Array.isArray(movie.genres) && movie.genres.length
      ? movie.genres
      : (
          movie.category &&
          !['Movies', 'TV Shows'].includes(movie.category)
            ? [movie.category]
            : ['Other']
        );

    return [...new Set(
      tags.map(tag => aliases[tag] || tag)
    )];
  }

  function type(movie) {
    return movie.category === 'TV Shows' ? 'TV Shows' : 'Movies';
  }

  function matches(movie, query, category, mediaType) {
    const tags = genres(movie);

    const searchable = [
      movie.title,
      movie.category,
      ...(movie.genres || []),
      ...tags,
      movie.year
    ].join(' ').toLowerCase();

    return (
      (!query || searchable.includes(query.toLowerCase())) &&
      (!category || tags.includes(category)) &&
      (!mediaType || mediaType === 'All' || type(movie) === mediaType)
    );
  }

  function categories(movies) {
    return [...new Set(movies.flatMap(genres))].sort();
  }

  function textPoster(movie) {
    const poster = document.createElement('span');
    poster.className = 'collection-poster movie-poster-text';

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
    button.className = 'movie-card';
    button.setAttribute(
      'aria-label',
      'Watch ' + movie.title +
      (movie.year ? ' (' + movie.year + ')' : '')
    );

    const posterWrap = document.createElement('span');
    posterWrap.className = 'movie-poster';

    if (movie.poster) {
      const image = document.createElement('img');

      // Handles both relative and absolute poster paths.
      image.src = movie.poster.replace(/^\/+/, './');
      image.alt = movie.title + ' poster';
      image.width = 342;
      image.height = 513;
      image.loading = 'lazy';
      image.decoding = 'async';

      image.addEventListener('error', () => {
        posterWrap.replaceWith(textPoster(movie));
      }, { once: true });

      posterWrap.appendChild(image);
    } else {
      posterWrap.appendChild(textPoster(movie));
    }

    const play = document.createElement('span');
    play.className = 'movie-play-icon';
    play.setAttribute('aria-hidden', 'true');
    play.textContent = '▶';

    const info = document.createElement('span');
    info.className = 'movie-info';

    const title = document.createElement('span');
    title.className = 'movie-title';
    title.textContent = movie.title;

    const meta = document.createElement('span');
    meta.className = 'movie-meta';

    meta.textContent = [
      type(movie),
      movie.year,
      genres(movie)[0]
    ].filter(Boolean).join(' · ');

    info.append(title, meta);
    button.append(posterWrap, play, info);

    button.addEventListener('click', () => {
      if (typeof onOpen === 'function') {
        onOpen(movie);
      }
    });

    return button;
  }

  window.GVMovieLibrary = {
    load,
    matches,
    categories,
    genres,
    type,
    card
  };
})();
