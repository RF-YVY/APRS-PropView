(() => {
    'use strict';

    const dialog = document.getElementById('propagation-replay');
    const element = (name) => document.getElementById('replay-' + name);
    const form = element('range');
    const map = element('map');
    const graph = element('graph');
    const mapContext = map.getContext('2d');
    const graphContext = graph.getContext('2d');
    const position = element('position');
    const play = element('play');
    const exportButton = element('export');
    const cancelButton = element('cancel');
    const status = element('status');
    const exportStatus = element('export-status');
    const player = element('player');
    const effects = PropViewMap.prototype;
    const direct = '#f85149';
    const relayed = '#ffbd55';
    const duration = 24000;
    const graphLeft = 58;
    const graphRight = graph.width - 16;
    let session;
    let request;
    let frame;
    let fraction = 0;
    let alertTime;
    let recording;
    const exportTimestamp = new Intl.DateTimeFormat(undefined, {
        year: 'numeric', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
    });

    function upperBound(rows, timestamp) {
        let low = 0;
        let high = rows.length;
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (rows[middle].timestamp <= timestamp) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    function validCoordinates(lat, lon) {
        return Number.isFinite(lat) && Math.abs(lat) <= 90
            && Number.isFinite(lon) && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0);
    }

    function makeMap(data) {
        const background = document.createElement('canvas');
        background.width = map.width;
        background.height = map.height;
        const ctx = background.getContext('2d');
        const anchor = data.observations[0]?.longitude ?? data.receiver[1] ?? 0;
        const worldPoint = (latitude, longitude) => {
            const offset = ((longitude - anchor + 540) % 360) - 180;
            return L.CRS.EPSG3857.latLngToPoint(L.latLng(latitude, anchor + offset), 0);
        };
        const origin = validCoordinates(...data.receiver) ? worldPoint(...data.receiver) : null;
        const points = [];
        const positions = new Map();
        const parser = { myCallsign: data.callsign };
        for (const row of data.observations) {
            row.point = worldPoint(row.latitude, row.longitude);
            row.receiver = validCoordinates(row.receiver_latitude, row.receiver_longitude)
                ? worldPoint(row.receiver_latitude, row.receiver_longitude) : null;
            positions.set(row.callsign.toUpperCase(), row.point);
            const digis = effects._parseDigiPath.call(parser, row.path).map(call => positions.get(call.toUpperCase()));
            const destination = row.receiver || origin;
            if (destination && (row.is_direct || (digis.length && digis.length === row.hop_count && digis.every(Boolean)))) {
                row.route = [row.point, ...digis, destination];
            }
            points.push(row.point);
            if (row.receiver) points.push(row.receiver);
        }
        if (origin && (!points.length || data.observations.some(row => !row.receiver))) points.push(origin);
        if (!points.length) points.push(worldPoint(0, anchor));
        let left = Infinity;
        let right = -Infinity;
        let top = Infinity;
        let bottom = -Infinity;
        for (const point of points) {
            left = Math.min(left, point.x);
            right = Math.max(right, point.x);
            top = Math.min(top, point.y);
            bottom = Math.max(bottom, point.y);
        }
        const scale = Math.min(8192, (map.width - 100) / (right - left), (map.height - 100) / (bottom - top));
        const offsetX = (left + right) / 2 * scale - map.width / 2;
        const offsetY = (top + bottom) / 2 * scale - map.height / 2;
        const project = (point) => ({ x: point.x * scale - offsetX, y: point.y * scale - offsetY });
        ctx.fillStyle = '#111b29';
        ctx.fillRect(0, 0, map.width, map.height);

        const zoom = Math.max(0, Math.min(data.tile_max_zoom, Math.floor(Math.log2(scale))));
        const side = 2 ** zoom;
        const size = 256 * scale / side;
        const tiles = [];
        let failedTiles = 0;
        for (let y = Math.max(0, Math.floor(offsetY / size)); y < Math.min(side, (offsetY + map.height) / size); y++) {
            for (let x = Math.floor(offsetX / size); x < (offsetX + map.width) / size; x++) {
                const tileX = ((x % side) + side) % side;
                tiles.push(loadImage('/api/map-tiles/' + zoom + '/' + tileX + '/' + y).then(image => {
                    if (!image) {
                        failedTiles++;
                        return;
                    }
                    ctx.drawImage(image, x * size - offsetX, y * size - offsetY, size, size);
                    ctx.fillStyle = 'rgba(8, 16, 27, .52)';
                    ctx.fillRect(x * size - offsetX, y * size - offsetY, size, size);
                }));
            }
        }
        const attribution = new DOMParser().parseFromString(data.tile_attribution, 'text/html').body.textContent;
        return { background, project, origin, attribution, ready: Promise.all(tiles).then(() => failedTiles) };
    }

    function loadImage(url) {
        return new Promise(resolve => {
            const image = new Image();
            const finish = (result) => {
                clearTimeout(timeout);
                image.onload = null;
                image.onerror = null;
                resolve(result);
            };
            const timeout = setTimeout(() => finish(null), 6500);
            image.onload = () => finish(image);
            image.onerror = () => finish(null);
            image.src = url;
        });
    }

    function label(ctx, text, x, y, align = 'left') {
        ctx.font = '14px system-ui, sans-serif';
        ctx.textAlign = align;
        ctx.lineWidth = 4;
        ctx.strokeStyle = '#111b29';
        ctx.fillStyle = '#fff';
        ctx.strokeText(text, x, y);
        ctx.fillText(text, x, y);
    }

    function drawStation(row, progress) {
        const { x, y } = session.view.project(row.point);
        const color = row.is_direct ? direct : relayed;
        const sprite = getAPRSSpritePosition(row.symbol_table, row.symbol_code);
        const image = sprite && session.sprites.get(sprite.url);
        mapContext.save();
        mapContext.beginPath();
        mapContext.arc(x, y, 9 + 20 * progress, 0, 2 * Math.PI);
        mapContext.strokeStyle = color;
        mapContext.globalAlpha = .85 * (1 - progress);
        mapContext.lineWidth = 2;
        mapContext.stroke();
        mapContext.restore();
        if (image) {
            mapContext.drawImage(image, sprite.x, sprite.y, 16, 16, x - 9, y - 9, 18, 18);
        } else {
            mapContext.beginPath();
            mapContext.arc(x, y, 4, 0, 2 * Math.PI);
            mapContext.fillStyle = color;
            mapContext.fill();
        }
        if (progress < .5) label(mapContext, row.callsign, x + 12, y - 8);
    }

    function drawExportBanner(timestamp, callsign) {
        const ctx = mapContext;
        const title = callsign ? 'APRS PropView  ·  ' + callsign : 'APRS PropView';
        const time = exportTimestamp.format(new Date(timestamp * 1000));
        const x = 14;
        const y = 14;
        const padding = 11;
        ctx.save();
        ctx.font = '600 15px system-ui, sans-serif';
        const titleWidth = ctx.measureText(title).width;
        ctx.font = '13px system-ui, sans-serif';
        const width = Math.ceil(Math.max(titleWidth, ctx.measureText(time).width)) + 2 * padding;
        ctx.beginPath();
        ctx.roundRect(x, y, width, 49, 7);
        ctx.fillStyle = 'rgba(10, 20, 33, .78)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(178, 204, 231, .33)';
        ctx.stroke();
        ctx.textAlign = 'left';
        ctx.fillStyle = '#f5f8ff';
        ctx.font = '600 15px system-ui, sans-serif';
        ctx.fillText(title, x + padding, y + 20);
        ctx.fillStyle = '#d0dfef';
        ctx.font = '13px system-ui, sans-serif';
        ctx.fillText(time, x + padding, y + 38);
        ctx.restore();
    }

    function drawMap(timestamp, exporting) {
        const { view, observations, start, end, callsign } = session;
        const trail = (end - start) * 1400 / duration;
        const heard = upperBound(observations, timestamp);
        const firstActive = upperBound(observations, timestamp - trail);
        mapContext.drawImage(view.background, 0, 0);
        const plotted = new Set();
        const recent = upperBound(observations, timestamp - Math.max(600, trail));
        for (let i = heard - 1; i >= recent && plotted.size < 100; i--) {
            const row = observations[i];
            if (plotted.has(row.callsign)) continue;
            plotted.add(row.callsign);
            drawStation(row, Math.min(1, (timestamp - row.timestamp) / trail));
        }
        for (let i = Math.max(firstActive, heard - 36); i < heard; i++) {
            const row = observations[i];
            if (!row.route) continue;
            const points = row.route.map(view.project);
            const metrics = effects._routeMetrics(points);
            if (!metrics.total) continue;
            const flow = { mode: 'enhanced', color: row.is_direct ? direct : relayed };
            effects._drawPacketRouteBase(mapContext, points, flow, .3);
            effects._drawEnhancedPacketFlow(mapContext, points, metrics, flow, (timestamp - row.timestamp) / trail);
        }
        const receiver = observations[heard - 1]?.receiver || view.origin;
        if (receiver) {
            const { x, y } = view.project(receiver);
            mapContext.fillStyle = '#8acaff';
            mapContext.fillRect(x - 4, y - 4, 8, 8);
            label(mapContext, callsign, x + 9, y + 16);
        }
        if (exporting) drawExportBanner(timestamp, callsign);
        else label(mapContext, 'APRS PropView  ·  ' + new Date(timestamp * 1000).toLocaleString(), 14, 24);
        mapContext.fillStyle = direct;
        mapContext.fillRect(14, map.height - 22, 8, 8);
        label(mapContext, 'Direct RF', 27, map.height - 12);
        mapContext.fillStyle = relayed;
        mapContext.fillRect(104, map.height - 22, 8, 8);
        label(mapContext, 'Relayed RF', 117, map.height - 12);
        if (view.attribution) label(mapContext, view.attribution, map.width - 12, map.height - 12, 'right');
    }

    function drawGraph(timestamp) {
        const { start, end, history } = session;
        const ctx = graphContext;
        const x = (time) => graphLeft + (time - start) / (end - start) * (graphRight - graphLeft);
        const scale = session.graphMax;
        const baseline = 92;
        ctx.fillStyle = '#111b29';
        ctx.fillRect(0, 0, graph.width, graph.height);
        label(ctx, 'Regional maximum RF distance (km)', graphLeft, 18);
        label(ctx, String(scale), graphLeft - 6, 37, 'right');
        label(ctx, '0', graphLeft - 6, baseline, 'right');
        ctx.strokeStyle = '#435268';
        ctx.beginPath();
        ctx.moveTo(graphLeft, 34);
        ctx.lineTo(graphLeft, baseline);
        ctx.lineTo(graphRight, baseline);
        ctx.stroke();
        if (history.length) {
            const y = (row) => baseline - (row.max_distance_km || 0) / scale * 58;
            ctx.strokeStyle = '#579bd2';
            ctx.beginPath();
            for (let i = 0; i < history.length; i++) {
                const row = history[i];
                if (i > 0 && row.timestamp - history[i - 1].timestamp <= 120) {
                    ctx.lineTo(x(row.timestamp), y(row));
                } else {
                    ctx.moveTo(x(row.timestamp), y(row));
                }
            }
            ctx.stroke();
            ctx.fillStyle = '#79c0ff';
            for (const row of history) {
                ctx.fillRect(x(row.timestamp) - 1, y(row) - 1, 3, 3);
            }
            const current = history[upperBound(history, timestamp) - 1];
            if (current && timestamp - current.timestamp <= 120) {
                label(ctx, (current.max_distance_km || 0).toFixed(0) + ' km  ·  ' +
                    current.rf_station_count + ' RF stations', graphRight, 18, 'right');
            }
        } else {
            label(ctx, 'No propagation samples in this range', graph.width / 2, 66, 'center');
        }
        if (session.alertTime >= start && session.alertTime <= end) {
            ctx.fillStyle = relayed;
            ctx.fillRect(x(session.alertTime), 28, 2, baseline - 28);
            label(ctx, 'Alert', x(session.alertTime), 106, 'center');
        }
        ctx.fillStyle = '#fff';
        ctx.fillRect(x(timestamp), 28, 2, baseline - 28);
    }

    function render(value, exporting = false) {
        fraction = Math.min(1, Math.max(0, value));
        const timestamp = session.start + (session.end - session.start) * fraction;
        const time = new Date(timestamp * 1000).toLocaleString();
        position.value = Math.round(fraction * Number(position.max));
        position.setAttribute('aria-valuetext', time);
        element('time').value = time;
        drawMap(timestamp, exporting);
        drawGraph(timestamp);
    }

    function stopPlayback() {
        cancelAnimationFrame(frame);
        frame = null;
        play.textContent = 'Play';
    }

    function playReplay() {
        if (frame) {
            stopPlayback();
            return;
        }
        const started = performance.now() - (fraction === 1 ? 0 : fraction * duration);
        play.textContent = 'Pause';
        const tick = (now) => {
            render((now - started) / duration);
            if (fraction < 1) frame = requestAnimationFrame(tick);
            else stopPlayback();
        };
        frame = requestAnimationFrame(tick);
    }

    function localInput(seconds) {
        const date = new Date(seconds * 1000);
        return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
    }

    async function load(start, end, selectedAlert) {
        stopPlayback();
        request?.abort();
        const controller = new AbortController();
        request = controller;
        player.hidden = true;
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 86400) {
            status.textContent = 'Choose a time range of up to 24 hours.';
            return;
        }
        status.textContent = 'Loading historical RF observations…';
        exportStatus.textContent = '';
        try {
            const response = await fetch('/api/propagation/replay?start=' + start + '&end=' + end, { signal: controller.signal });
            if (response.status === 401) throw new Error('Sign in as an operator to load a replay.');
            const data = await response.json();
            if (!response.ok) throw new Error(data.message || 'Could not load that time range.');
            if (controller.signal.aborted) return;
            const view = makeMap(data);
            const sprites = new Map();
            const images = Promise.all([APRS_SPRITE.primary, APRS_SPRITE.alternate].map(async url => {
                sprites.set(url, await loadImage(url));
            }));
            const [failedTiles] = await Promise.all([view.ready, images]);
            if (controller.signal.aborted) return;
            const graphMax = Math.max(1, Math.ceil(Math.max(0, ...data.history.map(row => row.max_distance_km || 0))));
            session = { ...data, start, end, view, sprites, graphMax, alertTime: selectedAlert };
            const notes = [];
            if (!data.observations.length) notes.push('No mappable RF observations in this range.');
            if (view.origin && data.observations.some(row => !row.receiver)) {
                notes.push('Older observations use the configured receiver location.');
            }
            if (data.observations.some(row => !row.is_direct && !row.route)) {
                notes.push('Relayed paths with unknown hops appear as station icons.');
            }
            if (failedTiles) notes.push('Some map tiles are unavailable.');
            status.textContent = notes.join(' ');
            player.hidden = false;
            exportButton.disabled = !data.observations.length || !videoType();
            if (!videoType()) exportStatus.textContent = 'Video export is unavailable in this browser.';
            render(0);
        } catch (error) {
            if (!controller.signal.aborted) status.textContent = error.message;
        }
    }

    function videoType() {
        if (typeof MediaRecorder === 'undefined' || !map.captureStream) return '';
        return ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find(type => MediaRecorder.isTypeSupported(type));
    }

    function lockExport(locked) {
        for (const control of [...form.elements, play, exportButton, position]) control.disabled = locked;
        cancelButton.hidden = !locked;
    }

    function stopExport(job, cancelled = false) {
        job.cancelled ||= cancelled;
        cancelAnimationFrame(job.frame);
        if (job.recorder.state !== 'inactive') job.recorder.stop();
    }

    function exportReplay() {
        const type = videoType();
        if (!type || recording) return;
        stopPlayback();
        const previous = fraction;
        let stream;
        try {
            render(0, true);
            stream = map.captureStream(24);
            const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 900000 });
            const job = { recorder, frame: null, cancelled: false };
            const chunks = [];
            recorder.ondataavailable = ({ data }) => {
                if (data.size) chunks.push(data);
            };
            recorder.onerror = () => {
                job.error = true;
                stopExport(job, true);
            };
            recorder.onstop = () => {
                cancelAnimationFrame(job.frame);
                stream.getTracks().forEach(track => track.stop());
                recording = null;
                lockExport(false);
                render(previous);
                if (job.error || (!job.cancelled && !chunks.length)) {
                    exportStatus.textContent = 'Could not encode the replay video.';
                    return;
                }
                if (job.cancelled) {
                    exportStatus.textContent = 'Export cancelled.';
                    return;
                }
                const url = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType || type }));
                const link = document.createElement('a');
                link.href = url;
                const extension = type.includes('mp4') ? 'mp4' : 'webm';
                link.download = 'propagation-replay-' + new Date(session.start * 1000).toISOString().replace(/[:.]/g, '-') + '.' + extension;
                document.body.append(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 30000);
                exportStatus.textContent = 'Video download started.';
            };
            recorder.start(1000);
            recording = job;
            lockExport(true);
            const started = performance.now();
            const tick = (now) => {
                render((now - started) / duration, true);
                exportStatus.textContent = 'Exporting video… ' + Math.round(fraction * 100) + '%';
                if (now - started >= duration + 500) stopExport(job);
                else job.frame = requestAnimationFrame(tick);
            };
            job.frame = requestAnimationFrame(tick);
        } catch {
            stream?.getTracks().forEach(track => track.stop());
            render(previous);
            exportStatus.textContent = 'Could not start video export.';
        }
    }

    function openReplay({ start, end, marker } = {}) {
        if (recording) return;
        const now = Math.ceil(Date.now() / 1000);
        alertTime = marker;
        end = Math.min(now, Math.ceil(end ?? (marker ? marker + 1800 : now)));
        start = Math.max(end - 86400, Math.floor(start ?? ((marker || now) - 3600)));
        element('start').value = localInput(start);
        element('end').value = localInput(end);
        if (!dialog.open) dialog.showModal();
        load(start, end, alertTime);
    }

    window.pvReplay = { open: openReplay };
    document.addEventListener('click', (event) => {
        const button = event.target.closest('[data-open-replay]');
        if (button) openReplay({ marker: Number(button.dataset.openReplay) || undefined });
    });
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (recording) return;
        load(new Date(element('start').value).getTime() / 1000,
            new Date(element('end').value).getTime() / 1000, alertTime);
    });
    element('close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        request?.abort();
        stopPlayback();
        if (recording) stopExport(recording, true);
    });
    play.addEventListener('click', playReplay);
    position.addEventListener('input', () => {
        stopPlayback();
        render(Number(position.value) / Number(position.max));
    });
    graph.addEventListener('pointerdown', (event) => {
        if (recording) return;
        const bounds = graph.getBoundingClientRect();
        stopPlayback();
        render(((event.clientX - bounds.left) * graph.width / bounds.width - graphLeft) / (graphRight - graphLeft));
    });
    exportButton.addEventListener('click', exportReplay);
    cancelButton.addEventListener('click', () => {
        if (recording) stopExport(recording, true);
    });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && recording) stopExport(recording, true);
    });
})();
