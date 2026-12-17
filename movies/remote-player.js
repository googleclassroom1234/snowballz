(function () {
  'use strict';
  const endpoint = 'https://dxwjxzmlezfyursysays.supabase.co/functions/v1/gv-media-player';
  const publicKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR4d2p4em1sZXpmeXVyc3lzYXlzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg3MTM1MzAsImV4cCI6MjA5NDI4OTUzMH0.BQZdvlRD1ykfSV0bhlxt77Nb90DzvcX4NI2LrMK4n_0';
  // All servers except Server 1 block popups, parent navigation, native
  // dialogs, forms and downloads. Server 1 requires an unsandboxed frame.
  const sandbox = 'allow-scripts allow-same-origin allow-presentation';

  function create(movie) {
    const element = document.createElement('div');
    element.className = 'remote-video';
    const status = document.createElement('p');
    status.className = 'movie-resume';
    status.setAttribute('role', 'status');
    const controls = document.createElement('div');
    controls.className = 'cinema-source-controls';
    const retry = document.createElement('button');
    retry.type = 'button'; retry.className = 'movie-player-back'; retry.textContent = 'Reload video';
    function selector(name) {
      const label = document.createElement('label');
      label.textContent = name;
      const select = document.createElement('select');
      select.setAttribute('aria-label', name);
      label.append(select); controls.append(label);
      return select;
    }
    const server = selector('Server');
    const season = selector('Season');
    const episode = selector('Episode');
    // CineSrc's player cannot read its own ASS/SSA tracks, which it picks first
    // for most anime; its SRT tracks of the same language play fine.
    const subtitleHint = document.createElement('p');
    subtitleHint.className = 'cinema-source-hint';
    subtitleHint.textContent = 'Subtitles say “unsupported or malformed”? Open subtitles in the player and pick a different track of the same language, such as English (SDH).';
    subtitleHint.hidden = true;
    controls.append(subtitleHint);
    season.parentElement.hidden = episode.parentElement.hidden = movie.category !== 'TV Shows';
    const selection = {};
    let controller, generation = 0, destroyed = false;
    function options(select, items, current) {
      select.replaceChildren(...items.map(item => {
        const option = document.createElement('option');
        option.value = String(item.value); option.textContent = item.label;
        return option;
      }));
      select.value = String(current);
    }
    options(server, [0, 1, 2, 3].map(id => ({value:id,label:'Server '+(id+1)})), 3);
    async function load() {
      const opening = ++generation;
      controller?.abort(); controller = new AbortController();
      status.textContent = 'Loading video…';
      subtitleHint.hidden = true;
      element.replaceChildren(status);
      season.disabled = episode.disabled = true;
      try {
        const response = await fetch(endpoint, {
          method: 'POST', headers: { 'Content-Type': 'application/json', apikey: publicKey, Authorization: 'Bearer ' + publicKey },
          body: JSON.stringify({ id: movie.id, ...selection }), signal: controller.signal, cache: 'no-store'
        });
        if (!response.ok) throw new Error('Playback lookup returned ' + response.status);
        const data = await response.json();
        if (destroyed || opening !== generation) return;
        const url = new URL(data.url);
        if (url.protocol !== 'https:' || url.username || url.password || url.origin === location.origin) throw new Error('Invalid player');
        if (!Array.isArray(data.servers) || !data.servers.length) throw new Error('Missing servers');
        Object.assign(selection, {server:data.server});
        options(server, data.servers.map(item => ({value:item.id,label:item.label})), data.server);
        season.parentElement.hidden = episode.parentElement.hidden = !Array.isArray(data.seasons);
        if (data.seasons) {
          Object.assign(selection, {season:data.season,episode:data.episode});
          options(season, data.seasons.map(item => ({value:item.number,label:item.name || 'Season '+item.number})), data.season);
          options(episode, data.episodes.map(item => ({value:item.number,label:item.number+'. '+item.name})), data.episode);
          season.disabled = episode.disabled = false;
        }
        const frame = document.createElement('iframe');
        frame.title = movie.title + ' — video player';
        if (data.server !== 0) frame.setAttribute('sandbox', sandbox);
        frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
        frame.allowFullscreen = true;
        frame.referrerPolicy = 'no-referrer';
        frame.src = url.href;
        element.replaceChildren(frame);
        subtitleHint.hidden = !/(^|\.)cinesrc\.st$/.test(url.hostname);
      } catch (error) {
        if (destroyed || opening !== generation || error.name === 'AbortError') return;
        console.warn('Video player:', error.message);
        status.textContent = 'This video could not load. Choose another server or reload.';
        element.replaceChildren(status);
        // Retain earlier episode choices so an unavailable episode does not trap the viewer.
        season.disabled = !season.options.length;
        episode.disabled = !episode.options.length;
      }
    }
    server.addEventListener('change', () => { selection.server = Number(server.value); load(); });
    season.addEventListener('change', () => { selection.season = Number(season.value); delete selection.episode; load(); });
    episode.addEventListener('change', () => { selection.episode = Number(episode.value); load(); });
    retry.addEventListener('click', load);
    load();
    return {element,controls,retry,destroy() {destroyed = true; generation++; controller?.abort(); element.replaceChildren();}};
  }
  window.GVRemotePlayer = {create};
})();
