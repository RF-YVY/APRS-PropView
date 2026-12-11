/** Shared opening details for the map, propagation meters and band-opening alerts. */
(() => {
    const phases = { developing: 'Developing', confirmed: 'Confirmed', peak: 'Peak', fading: 'Fading' };
    let latest;
    let receiverStatus;
    let baseline;
    let dialog;
    let mapCard;
    let selectedAlert;
    const dateTime = (seconds) => new Date(seconds * 1000).toLocaleString();
    const distance = (km) => window.formatDist(km || 0, 0);

    window.pvHistoryQuery = () => new URLSearchParams({
        path_type: localStorage.getItem('pvHistoryPath') || 'direct',
        port: localStorage.getItem('pvHistoryPort') || ''
    }).toString();

    function describePath(station) {
        if (!station?.callsign) return '';
        const bearing = Number.isFinite(station.heading) ? ' · ' + Math.round(station.heading) + '°' : '';
        return station.callsign + ' · ' + distance(station.distance_km) + bearing;
    }

    function updateMapCard() {
        if (!mapCard) return;
        const event = latest?.event;
        const phase = event?.active && phases[event.state];
        mapCard.hidden = !phase;
        if (!phase) return;
        mapCard.dataset.phase = event.state;
        const path = describePath(latest.my_top_station);
        const since = new Date(event.started_at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        mapCard.querySelector('#map-opening-phase').textContent = phase + ' · Since ' + since;
        const summary = mapCard.querySelector('#map-opening-summary');
        summary.hidden = !path;
        summary.textContent = path ? 'Direct RF · ' + path : '';
    }

    function liveMetrics(scope) {
        const direct = scope === 'direct';
        const data = latest || {};
        const evidence = data.evidence || {};
        const confidence = evidence.confidence?.[scope];
        const lines = [
            'Observation state: ' + (evidence.state || 'waiting for RF').replaceAll('_', ' '),
            'Receiver: ' + (receiverStatus?.rf_connected ? 'connected' : 'disconnected or unavailable')
        ];
        if (confidence) lines.push('Confidence: ' + confidence.level + ' (' + confidence.score + '/100). ' + confidence.reason);
        if (evidence.last_rf_packet_age_seconds != null) {
            lines.push('Last RF packet: ' + evidence.last_rf_packet_age_seconds + ' seconds before the latest sample.');
        }
        if (!direct && baseline?.baseline_samples) {
            lines.push('Regional baseline for this hour: ' + baseline.baseline_count_mean + ' stations, longest path ' +
                distance(baseline.baseline_dist_mean) + ' (' + baseline.baseline_samples + ' samples).');
        }
        if (evidence.score_basis) lines.push(evidence.score_basis + '.');
        if (evidence.state === 'awaiting_live') lines.push('Showing stored receptions while waiting for live RF.');
        lines.push('The score describes observed APRS activity. Weak or missing reception can also reflect receiver conditions.');
        return {
            score: direct ? data.my_score : data.score,
            count: direct ? data.my_stations_1h : data.regional_stations_1h,
            farthest: direct ? data.my_max_distance_km : data.max_distance_km,
            path: direct ? describePath(data.my_top_station) : '',
            lines,
        };
    }

    function alertMetrics(alert) {
        const path = alert.top_station && describePath({
            callsign: alert.top_station, distance_km: alert.max_distance_km, heading: alert.top_station_heading
        });
        const threshold = alert.threshold;
        return {
            score: alert.score,
            count: alert.rf_stations,
            farthest: alert.max_distance_km,
            path,
            lines: threshold ? ['Alert thresholds: ' + threshold.stations + ' stations and ' + distance(threshold.distance_km) + '.'] : [],
        };
    }

    function activeOpening() {
        return selectedAlert ? selectedAlert.opening : latest?.event;
    }

    function render() {
        if (!dialog?.open) return;
        const field = (name) => dialog.querySelector('[data-opening-' + name + ']');
        const event = activeOpening();
        const scope = field('scope').value;
        const metrics = selectedAlert ? alertMetrics(selectedAlert) : liveMetrics(scope);
        field('scope').disabled = Boolean(selectedAlert);
        const details = [];
        if (event?.active) {
            details.push((phases[event.state] || 'Active') + (selectedAlert ? ' at alert' : '') +
                ' · Started ' + dateTime(event.started_at));
        } else if (event?.started_at && event.ended_at >= event.started_at) {
            details.push('Ended ' + dateTime(event.ended_at));
        }
        else if (!selectedAlert) details.push('No band opening is active.');
        if (selectedAlert) details.push('Alert recorded ' + dateTime(selectedAlert.timestamp));
        field('state').textContent = details.join(' · ');
        field('title').textContent = event?.started_at || selectedAlert ? 'Band opening details' : 'Propagation evidence';
        field('score').textContent = Number.isFinite(metrics.score) ? Math.round(metrics.score) : '—';
        field('count').textContent = metrics.count ?? '—';
        field('distance').textContent = Number.isFinite(metrics.farthest) ? distance(metrics.farthest) : '—';
        field('path').hidden = !metrics.path;
        field('path').textContent = metrics.path ? 'Longest direct path · ' + metrics.path : '';
        field('evidence').textContent = metrics.lines.join('\n\n');
        field('message').textContent = selectedAlert?.message || '';
        field('alert').hidden = !selectedAlert?.message;
        field('replay').hidden = !(selectedAlert || event?.started_at);
    }

    async function open(scope, alert = null) {
        if (!dialog) return;
        selectedAlert = alert;
        dialog.querySelector('[data-opening-scope]').value = scope;
        dialog.querySelector('[data-opening-alert]').open = false;
        if (!dialog.open) dialog.showModal();
        render();
        if (alert || baseline) return;
        try {
            const response = await fetch('/api/analytics/anomaly');
            if (response.ok) baseline = await response.json();
        } catch (_) {}
        render();
    }

    function replay() {
        const event = activeOpening();
        const marker = selectedAlert?.timestamp ?? event?.started_at;
        const start = event?.started_at;
        const end = selectedAlert ? undefined : event?.active ? undefined : event?.ended_at;
        dialog.close();
        window.pvReplay?.open({
            start: start && Math.min(start - 60, (marker || start) - 60),
            end: event?.active && !selectedAlert ? Date.now() / 1000 : end,
            marker,
        });
    }

    window.pvEvidence = {
        update(data, status) { latest = data; receiverStatus = status; updateMapCard(); render(); },
        status(status) { receiverStatus = status; render(); },
        openAlert(alert) { if (alert) open(alert.type === 'regional_watch' ? 'regional' : 'direct', alert); },
    };

    document.addEventListener('DOMContentLoaded', () => {
        dialog = document.createElement('dialog');
        dialog.id = 'opening-details';
        dialog.setAttribute('aria-labelledby', 'opening-details-title');
        dialog.innerHTML = `
            <header>
                <h2 id="opening-details-title" data-opening-title>Band opening details</h2>
                <button type="button" class="btn btn-sm" data-opening-close>Close</button>
            </header>
            <p data-opening-state></p>
            <label>RF evidence <select data-opening-scope>
                <option value="direct">My Station · Direct RF</option>
                <option value="regional">Regional · All RF</option>
            </select></label>
            <dl>
                <div><dt>Score</dt><dd data-opening-score></dd></div>
                <div><dt>RF stations</dt><dd data-opening-count></dd></div>
                <div><dt>Maximum distance</dt><dd data-opening-distance></dd></div>
            </dl>
            <p data-opening-path></p>
            <p data-opening-evidence></p>
            <details data-opening-alert><summary>Alert message</summary><p data-opening-message></p></details>
            <footer><button type="button" class="btn btn-sm" data-opening-replay>Replay opening</button></footer>`;
        document.body.appendChild(dialog);
        dialog.querySelector('[data-opening-close]').onclick = () => dialog.close();
        dialog.querySelector('[data-opening-scope]').onchange = render;
        dialog.querySelector('[data-opening-replay]').onclick = replay;
        mapCard = document.getElementById('map-opening-card');
        if (mapCard) {
            L.DomEvent.disableClickPropagation(mapCard);
            mapCard.onclick = () => open('direct');
            updateMapCard();
        }
        for (const [id, scope, name] of [
            ['prop-meter-my', 'direct', 'My Station'], ['prop-meter-reg', 'regional', 'Regional']
        ]) {
            const meter = document.getElementById(id);
            if (!meter) continue;
            meter.tabIndex = 0;
            meter.setAttribute('role', 'button');
            meter.setAttribute('aria-haspopup', 'dialog');
            meter.setAttribute('aria-label', name + ' propagation details');
            meter.title = 'Show band opening and RF evidence';
            meter.onclick = () => open(scope);
            meter.onkeydown = event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    meter.click();
                }
            };
        }
    });
})();
