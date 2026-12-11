/**
 * Analytics module — Longest Path, Heatmap, Reliability, Best Times, Alerts.
 */

(function () {
    'use strict';

    // ── State ──────────────────────────────────────────────────
    let _initialized = false;
    const ANALYTICS_SECTION_KEY = 'pvAnalyticsSection';
    let lastWeatherSamples = [];
    const WEATHER_CHARTS = {
        'weather-temp-chart': ['temperature_f', 'Temperature', 'F', '#ff7b72'],
        'weather-wind-chart': ['wind_speed_mph', 'Wind', 'mph', '#58a6ff'],
        'weather-pressure-chart': ['pressure_mb', 'Pressure', 'mb', '#d2a8ff'],
        'weather-humidity-chart': ['humidity', 'Humidity', '%', '#3fb950'],
    };

    // Dashboard and export buttons are wired once, at load, so they work
    // even if an earlier module's init throws before init() runs.
    document.addEventListener('click', (e) => {
        if (e.target.closest?.('#btn-weather-dashboard')) {
            showWeatherDashboard();
            return;
        }
        const exportBtn = e.target.closest?.('[data-export-type][data-export-format]');
        if (exportBtn) exportData(exportBtn.dataset.exportType, exportBtn.dataset.exportFormat);
    });

    // ── Initialization ─────────────────────────────────────────

    function init() {
        if (_initialized) return;
        _initialized = true;

        // Sub-tab switching within Analytics
        document.querySelectorAll('.analytics-subtab').forEach(btn => {
            btn.addEventListener('click', () => {
                const sectionId = btn.dataset.section;
                setActiveSection(sectionId);
                loadSectionData(sectionId);
            });
        });

        for (const [id, key, fallback] of [['history-path-type','pvHistoryPath','direct'], ['history-port','pvHistoryPort','']]) {
            const input = document.getElementById(id);
            if (!input) continue;
            input.value = localStorage.getItem(key) || fallback;
            input.addEventListener('change', () => {
                localStorage.setItem(key, input.value.trim());
                loadBearingSectors(); loadLeaderboard(); if (window.pvMap) { window.pvMap._observedRangeFetchedAt = 0; window.pvMap.updateObservedRange(); }
            });
        }
        // Filter change handlers
        document.getElementById('leaderboard-hours')?.addEventListener('change', () => loadLeaderboard());
        document.getElementById('leaderboard-include-suspect')?.addEventListener('change', () => loadLeaderboard());
        document.getElementById('heatmap-hours')?.addEventListener('change', () => loadHeatmap());
        document.getElementById('reliability-hours')?.addEventListener('change', () => loadReliability());
        document.getElementById('besttime-days')?.addEventListener('change', () => loadBestTimes());
        document.getElementById('bearing-hours')?.addEventListener('change', () => loadBearingSectors());
        document.getElementById('sporadic-e-hours')?.addEventListener('change', () => loadSporadicE());
        document.getElementById('first-heard-hours')?.addEventListener('change', () => loadFirstHeard());
        document.getElementById('first-heard-direct-only')?.addEventListener('change', () => loadFirstHeard());
        document.getElementById('weather-analytics-hours')?.addEventListener('change', () => loadWeatherGraphs());
        document.getElementById('weather-mesh-radius')?.addEventListener('change', () => loadWeatherMesh());
        document.querySelector('.weather-analytics-grid')?.addEventListener('click', (e) => {
            const canvas = e.target.closest('canvas');
            if (canvas && WEATHER_CHARTS[canvas.id]) showWeatherGraphPopout(canvas.id);
        });

        const savedSection = localStorage.getItem(ANALYTICS_SECTION_KEY);
        if (savedSection && document.getElementById(savedSection)) {
            setActiveSection(savedSection);
        }
    }

    function setActiveSection(sectionId, persist = true) {
        document.querySelectorAll('.analytics-subtab').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.analytics-section').forEach(s => s.classList.remove('active'));
        document.querySelector(`.analytics-subtab[data-section="${sectionId}"]`)?.classList.add('active');
        document.getElementById(sectionId)?.classList.add('active');
        if (persist) localStorage.setItem(ANALYTICS_SECTION_KEY, sectionId);
    }

    function loadSectionData(sectionId) {
        switch (sectionId) {
            case 'sec-leaderboard': loadLeaderboard(); break;
            case 'sec-heatmap': loadHeatmap(); break;
            case 'sec-reliability': loadReliability(); break;
            case 'sec-besttime': loadBestTimes(); break;
            case 'sec-alerts': loadAlerts(); break;
            case 'sec-anomaly': loadAnomaly(); break;
            case 'sec-bearing': loadBearingSectors(); break;
            case 'sec-historical': loadHistorical(); break;
            case 'sec-sporadic-e': loadSporadicE(); break;
            case 'sec-first-heard': loadFirstHeard(); break;
            case 'sec-weather': loadWeatherGraphs(); break;
        }
    }

    function loadAllData() {
        // Load whichever section is currently active
        const active = document.querySelector('.analytics-section.active');
        if (active) loadSectionData(active.id);
    }

    // ── Longest Path Leaderboard ───────────────────────────────

    async function loadLeaderboard() {
        const hours = document.getElementById('leaderboard-hours')?.value || 24;
        const includeSuspect = document.getElementById('leaderboard-include-suspect')?.checked || false;
        const container = document.getElementById('leaderboard-list');
        if (!container) return;

        try {
            const resp = await fetch(`/api/analytics/longest-paths?hours=${hours}&limit=25&include_suspect=${includeSuspect}&${window.pvHistoryQuery()}`);
            const data = await resp.json();

            const note = document.getElementById('leaderboard-quality-note');
            if (note) {
                const excluded = Number(data.excluded_count || 0);
                note.textContent = excluded && !includeSuspect
                    ? `${excluded} station${excluded === 1 ? '' : 's'} held out as unconfirmed. Direct RF paths are not limited by the map range.`
                    : 'Direct RF paths are not limited by the map range. Very long paths need a confirming reception.';
            }

            if (!data.paths || data.paths.length === 0) {
                container.innerHTML = '<div class="analytics-empty">No RF stations with distance data in this time window.</div>';
                return;
            }

            let html = '<div class="leaderboard-table">';
            html += '<div class="lb-header"><span class="lb-rank">#</span><span class="lb-call">Station</span><span class="lb-dist">Distance</span><span class="lb-time">Last Heard</span></div>';

            data.paths.forEach(p => {
                const medal = p.rank <= 3 ? ['🥇', '🥈', '🥉'][p.rank - 1] : p.rank;
                const time = new Date(p.last_heard * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                const distKm = p.distance_km.toFixed(1);
                const distMi = p.distance_mi.toFixed(1);

                const suspect = p.quality_status === 'suspect';
                const reason = suspect ? ` title="${_esc(p.quality_reason || 'Unconfirmed position')}"` : '';
                html += `<div class="lb-row${p.rank <= 3 ? ' lb-top' : ''}${suspect ? ' lb-suspect' : ''}"${reason}>`;
                html += `<span class="lb-rank">${medal}</span>`;
                html += `<span class="lb-call">${_esc(p.callsign)}${suspect ? ' <small>unconfirmed</small>' : ''}</span>`;
                html += `<span class="lb-dist">${window.formatDist(p.distance_km)}</span>`;
                html += `<span class="lb-time">${time}</span>`;
                html += `</div>`;
            });

            html += '</div>';
            container.innerHTML = html;

        } catch (e) {
            container.innerHTML = '<div class="analytics-empty">Failed to load leaderboard.</div>';
            console.error('Leaderboard error:', e);
        }
    }

    // ── Propagation Heatmap ────────────────────────────────────

    async function loadHeatmap() {
        const hours = document.getElementById('heatmap-hours')?.value || 24;

        try {
            const resp = await fetch(`/api/analytics/heatmap?hours=${hours}`);
            const data = await resp.json();

            drawHeatmapChart('heatmap-stations-chart', data.grid, 'avg_stations', 'Avg Stations');
            drawHeatmapChart('heatmap-distance-chart', data.grid, 'max_distance_km', `Max Distance (${window.distLabel()})`);

        } catch (e) {
            console.error('Heatmap error:', e);
        }
    }

    function drawHeatmapChart(canvasId, grid, field, label) {
        const canvas = document.getElementById(canvasId);
        if (!canvas || !grid || grid.length === 0) return;

        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        const padding = { top: 20, right: 10, bottom: 30, left: 40 };

        ctx.clearRect(0, 0, w, h);

        const chartW = w - padding.left - padding.right;
        const chartH = h - padding.top - padding.bottom;
        const barW = chartW / 24 - 1;

        const values = grid.map(g => g[field] || 0);
        const maxVal = Math.max(...values, 1);

        // Draw axes
        ctx.strokeStyle = '#30363d';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padding.left, padding.top);
        ctx.lineTo(padding.left, h - padding.bottom);
        ctx.lineTo(w - padding.right, h - padding.bottom);
        ctx.stroke();

        // Draw bars with heatmap colors
        grid.forEach((g, i) => {
            const val = g[field] || 0;
            const ratio = val / maxVal;
            const barH = ratio * chartH;
            const x = padding.left + (i * (chartW / 24)) + 0.5;
            const y = h - padding.bottom - barH;

            // Color gradient: dark blue → cyan → green → yellow → red
            const color = heatColor(ratio);
            ctx.fillStyle = color;
            ctx.fillRect(x, y, barW, barH);

            // Value label on tall bars
            if (ratio > 0.15 && val > 0) {
                ctx.fillStyle = '#e6edf3';
                ctx.font = '9px sans-serif';
                ctx.textAlign = 'center';
                const dv = field.includes('distance') ? (window.convertDist ? window.convertDist(val) : val) : val;
                const displayVal = dv >= 100 ? Math.round(dv) : dv.toFixed(1);
                ctx.fillText(displayVal, x + barW / 2, y - 3);
            }
        });

        // X-axis labels (every 3 hours)
        ctx.fillStyle = '#8b949e';
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        for (let i = 0; i < 24; i += 3) {
            const x = padding.left + (i * (chartW / 24)) + barW / 2;
            ctx.fillText(`${i.toString().padStart(2, '0')}`, x, h - padding.bottom + 14);
        }

        // Y-axis label
        ctx.fillStyle = '#6e7681';
        ctx.font = '10px sans-serif';
        ctx.save();
        ctx.translate(12, h / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.fillText(label, 0, 0);
        ctx.restore();
    }

    function heatColor(ratio) {
        // 0 = cold (dark blue), 1 = hot (red)
        if (ratio <= 0) return '#1a1e2e';
        if (ratio < 0.2) return '#1e3a5f';
        if (ratio < 0.4) return '#0d7377';
        if (ratio < 0.6) return '#3fb950';
        if (ratio < 0.8) return '#d29922';
        return '#f85149';
    }

    // ── Station Reliability ────────────────────────────────────

    async function loadReliability() {
        const hours = document.getElementById('reliability-hours')?.value || 24;
        const container = document.getElementById('reliability-list');
        if (!container) return;

        try {
            const resp = await fetch(`/api/analytics/reliability?hours=${hours}`);
            const data = await resp.json();

            if (!data.stations || data.stations.length === 0) {
                container.innerHTML = '<div class="analytics-empty">No stations with enough packets to score.</div>';
                return;
            }

            let html = '<div class="reliability-table">';
            html += '<div class="rel-header"><span class="rel-grade">Grade</span><span class="rel-call">Station</span><span class="rel-score">Score</span><span class="rel-pkts">Packets</span><span class="rel-int">Avg Interval</span></div>';

            data.stations.forEach(s => {
                const gradeClass = `grade-${s.grade.toLowerCase()}`;
                const intLabel = s.avg_interval_min > 0 ? `${s.avg_interval_min} min` : '—';
                const distLabel = s.distance_km ? window.formatDist(s.distance_km) : '';

                html += `<div class="rel-row">`;
                html += `<span class="rel-grade ${gradeClass}">${s.grade}</span>`;
                html += `<span class="rel-call">${_esc(s.callsign)}<span class="rel-dist">${distLabel}</span></span>`;
                html += `<span class="rel-score">${s.score}</span>`;
                html += `<span class="rel-pkts">${s.packet_count}</span>`;
                html += `<span class="rel-int">${intLabel}</span>`;
                html += `</div>`;
            });

            html += '</div>';
            container.innerHTML = html;

        } catch (e) {
            container.innerHTML = '<div class="analytics-empty">Failed to load reliability data.</div>';
            console.error('Reliability error:', e);
        }
    }

    // ── Best Time of Day ───────────────────────────────────────

    async function loadBestTimes() {
        const days = document.getElementById('besttime-days')?.value || 7;

        try {
            const resp = await fetch(`/api/analytics/best-times?days=${days}`);
            const data = await resp.json();

            // Best hours summary
            const summaryEl = document.getElementById('best-hours-summary');
            if (summaryEl && data.best_hours && data.best_hours.length > 0) {
                let html = '<div class="best-hours-cards">';
                data.best_hours.forEach((h, i) => {
                    const medals = ['🥇', '🥈', '🥉'];
                    html += `<div class="best-hour-card">`;
                    html += `<div class="best-hour-medal">${medals[i] || ''}</div>`;
                    html += `<div class="best-hour-time">${h.label}</div>`;
                    html += `<div class="best-hour-score">Score: ${h.composite_score}</div>`;
                    html += `<div class="best-hour-detail">${h.avg_stations} sample avg \u00b7 ${window.formatDist(h.avg_max_distance_km, 0)} avg max</div>`;
                    html += `</div>`;
                });
                html += '</div>';
                summaryEl.innerHTML = html;
            } else if (summaryEl) {
                summaryEl.innerHTML = '<div class="analytics-empty">Not enough data. Check back once propagation data accumulates.</div>';
            }

            // Hourly chart
            drawBestTimeChart(data.hours || []);

            // Day of week stats
            const dowEl = document.getElementById('dow-stats');
            if (dowEl && data.day_of_week) {
                let html = '<div class="dow-grid">';
                data.day_of_week.forEach(d => {
                    html += `<div class="dow-card">`;
                    html += `<div class="dow-name">${d.name.substring(0, 3)}</div>`;
                    html += `<div class="dow-val">${d.avg_stations} sample avg</div>`;
                    html += `<div class="dow-val">${window.formatDist(d.avg_max_distance_km, 0)} avg max</div>`;
                    html += `</div>`;
                });
                html += '</div>';
                dowEl.innerHTML = html;
            }

        } catch (e) {
            console.error('Best times error:', e);
        }
    }

    function drawBestTimeChart(hours) {
        const canvas = document.getElementById('besttime-chart');
        if (!canvas || !hours || hours.length === 0) return;

        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        const padding = { top: 20, right: 10, bottom: 30, left: 40 };

        ctx.clearRect(0, 0, w, h);

        const chartW = w - padding.left - padding.right;
        const chartH = h - padding.top - padding.bottom;
        const barW = chartW / 24 - 1;

        const scores = hours.map(h => h.composite_score || 0);
        const maxScore = Math.max(...scores, 1);

        // Axes
        ctx.strokeStyle = '#30363d';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padding.left, padding.top);
        ctx.lineTo(padding.left, h - padding.bottom);
        ctx.lineTo(w - padding.right, h - padding.bottom);
        ctx.stroke();

        // Bars
        hours.forEach((hr, i) => {
            const score = hr.composite_score || 0;
            const ratio = score / maxScore;
            const barH = ratio * chartH;
            const x = padding.left + (i * (chartW / 24)) + 0.5;
            const y = h - padding.bottom - barH;

            // Score-based color
            let color;
            if (score >= 75) color = '#58a6ff';
            else if (score >= 50) color = '#3fb950';
            else if (score >= 25) color = '#d29922';
            else if (score > 0) color = '#f85149';
            else color = '#21262d';

            ctx.fillStyle = color;
            ctx.fillRect(x, y, barW, barH);

            if (score > 0) {
                ctx.fillStyle = '#e6edf3';
                ctx.font = '8px sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText(Math.round(score), x + barW / 2, y - 3);
            }
        });

        // X-axis
        ctx.fillStyle = '#8b949e';
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        for (let i = 0; i < 24; i += 3) {
            const x = padding.left + (i * (chartW / 24)) + barW / 2;
            ctx.fillText(`${i.toString().padStart(2, '0')}:00`, x, h - padding.bottom + 14);
        }

        // Y label
        ctx.fillStyle = '#6e7681';
        ctx.font = '10px sans-serif';
        ctx.save();
        ctx.translate(12, h / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.fillText('Score', 0, 0);
        ctx.restore();
    }

    // ── Alerts ─────────────────────────────────────────────────

    async function loadAlerts() {
        // Status badge
        try {
            const statusResp = await fetch('/api/alerts/status');
            const status = await statusResp.json();
            const badge = document.getElementById('alert-status-badge');
            if (badge) {
                if (status.enabled) {
                    const bandOpen = status.my_band_open || status.regional_band_open;
                    badge.textContent = bandOpen ? '🔴 BAND OPEN' : '🟢 Monitoring';
                    badge.className = 'alert-badge ' + (bandOpen ? 'open' : 'on');
                } else {
                    badge.textContent = 'OFF';
                    badge.className = 'alert-badge off';
                }
            }
        } catch (e) { /* ignore */ }

        // History
        try {
            const histResp = await fetch('/api/alerts/history');
            const data = await histResp.json();
            const container = document.getElementById('alert-history');
            if (!container) return;

            if (!data.alerts || data.alerts.length === 0) {
                container.innerHTML = '<div class="analytics-empty">No alerts triggered yet.</div>';
                return;
            }

            let html = '';
            data.alerts.forEach((a, index) => {
                const time = new Date(a.timestamp * 1000).toLocaleString();
                html += `<div class="alert-item">`;
                html += `<div class="alert-time">${time}</div>`;
                html += `<div class="alert-msg">${_esc(a.message).replace(/\n/g, '<br>')}</div>`;
                if (['my_station_opening', 'regional_watch'].includes(a.type) && Number.isFinite(a.timestamp)) {
                    html += `<button type="button" class="btn btn-sm" data-opening-alert="${index}">View opening</button>`;
                }
                html += `</div>`;
            });
            container.innerHTML = html;
            for (const button of container.querySelectorAll('[data-opening-alert]')) {
                button.addEventListener('click', () => window.pvEvidence?.openAlert(data.alerts[button.dataset.openingAlert]));
            }

        } catch (e) {
            console.error('Alert history error:', e);
        }
    }

    // ── Anomaly Detection ────────────────────────────────────────

    async function loadAnomaly() {
        const container = document.getElementById('anomaly-status');
        if (!container) return;

        try {
            const resp = await fetch('/api/analytics/anomaly');
            const data = await resp.json();

            const level = data.anomaly_level || 'normal';
            const score = (data.anomaly_score || 0).toFixed(1);
            const countPct = (data.count_pct_above_avg || 0).toFixed(0);
            const distPct = (data.dist_pct_above_avg || 0).toFixed(0);

            const levelColors = {
                extreme: '#f85149',
                significant: '#d29922',
                notable: '#58a6ff',
                slight: '#3fb950',
                normal: '#484f58'
            };
            const color = levelColors[level] || '#484f58';

            let html = `<div class="anomaly-card" style="border-left: 4px solid ${color};">`;
            html += `<div class="anomaly-level" style="color:${color};">${level.toUpperCase()}</div>`;
            html += `<div class="anomaly-score">${score}σ from baseline</div>`;
            html += `<div class="anomaly-details">`;
            html += `<span>Stations: <b>${countPct >= 0 ? '+' : ''}${countPct}%</b> vs avg</span>`;
            html += `<span>Distance: <b>${distPct >= 0 ? '+' : ''}${distPct}%</b> vs avg</span>`;
            html += `</div>`;
            html += `</div>`;

            container.innerHTML = html;
        } catch (e) {
            container.innerHTML = '<div class="analytics-empty">Failed to load anomaly data.</div>';
            console.error('Anomaly error:', e);
        }
    }

    // ── Bearing Sectors ───────────────────────────────────────────

    async function loadBearingSectors() {
        const hours = document.getElementById('bearing-hours')?.value || 24;
        const container = document.getElementById('bearing-sector-list');
        if (!container) return;

        try {
            const resp = await fetch(`/api/analytics/bearing-sectors?hours=${hours}&${window.pvHistoryQuery()}`);
            const data = await resp.json();

            if (!data.sectors || data.sectors.length === 0) {
                container.innerHTML = '<div class="analytics-empty">No directional data yet.</div>';
                return;
            }

            // Draw radar chart
            drawBearingRadar(data.sectors);

            // Sector list
            let html = '';
            data.sectors.forEach(s => {
                if (s.station_count === 0) return;
                const isDominant = data.dominant_sectors && data.dominant_sectors.includes(s.sector);
                html += `<div class="bearing-sector-item${isDominant ? ' dominant' : ''}">`;
                html += `<span class="sector-name">${s.sector}</span>`;
                html += `<span class="sector-count">${s.station_count} stn</span>`;
                html += `<span class="sector-dist">max ${window.formatDist(s.max_distance_km)}</span>`;
                if (s.top_stations && s.top_stations.length > 0) {
                    html += `<span class="sector-calls">${s.top_stations.map(t => _esc(t.callsign)).join(', ')}</span>`;
                }
                html += `</div>`;
            });

            container.innerHTML = html || '<div class="analytics-empty">No active sectors.</div>';
        } catch (e) {
            container.innerHTML = '<div class="analytics-empty">Failed to load sector data.</div>';
            console.error('Bearing error:', e);
        }
    }

    function drawBearingRadar(sectors) {
        const canvas = document.getElementById('bearing-radar-chart');
        if (!canvas) return;

        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        const cx = w / 2;
        const cy = h / 2;
        const r = Math.min(cx, cy) - 30;

        ctx.clearRect(0, 0, w, h);

        // Background rings
        ctx.strokeStyle = '#30363d';
        ctx.lineWidth = 0.5;
        for (let i = 1; i <= 4; i++) {
            ctx.beginPath();
            ctx.arc(cx, cy, r * (i / 4), 0, 2 * Math.PI);
            ctx.stroke();
        }

        // Sector labels
        const sectorAngles = { 'N': -90, 'NE': -45, 'E': 0, 'SE': 45, 'S': 90, 'SW': 135, 'W': 180, 'NW': -135 };
        ctx.fillStyle = '#8b949e';
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        Object.entries(sectorAngles).forEach(([name, deg]) => {
            const rad = deg * Math.PI / 180;
            const lx = cx + (r + 18) * Math.cos(rad);
            const ly = cy + (r + 18) * Math.sin(rad);
            ctx.fillText(name, lx, ly);
        });

        // Find max for scaling
        const maxDist = Math.max(...sectors.map(s => s.max_distance_km || 0), 1);

        // Draw filled polygon
        ctx.beginPath();
        const sectorNames = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
        sectorNames.forEach((name, i) => {
            const sector = sectors.find(s => s.sector === name) || { max_distance_km: 0 };
            const ratio = (sector.max_distance_km || 0) / maxDist;
            const rad = sectorAngles[name] * Math.PI / 180;
            const px = cx + r * ratio * Math.cos(rad);
            const py = cy + r * ratio * Math.sin(rad);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        });
        ctx.closePath();
        ctx.fillStyle = 'rgba(88, 166, 255, 0.2)';
        ctx.fill();
        ctx.strokeStyle = '#58a6ff';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Draw dots
        sectorNames.forEach(name => {
            const sector = sectors.find(s => s.sector === name) || { max_distance_km: 0 };
            const ratio = (sector.max_distance_km || 0) / maxDist;
            const rad = sectorAngles[name] * Math.PI / 180;
            const px = cx + r * ratio * Math.cos(rad);
            const py = cy + r * ratio * Math.sin(rad);

            ctx.beginPath();
            ctx.arc(px, py, 4, 0, 2 * Math.PI);
            ctx.fillStyle = ratio > 0 ? '#58a6ff' : '#30363d';
            ctx.fill();
        });
    }

    // ── Historical Comparison ──────────────────────────────────────

    async function loadHistorical() {
        try {
            const resp = await fetch('/api/analytics/historical');
            const data = await resp.json();

            drawHistoricalChart('historical-count-chart', data, 'rf_station_count', 'Stations');
            drawHistoricalChart('historical-dist-chart', data, 'max_distance_km', `Distance (${window.distLabel()})`);
        } catch (e) {
            console.error('Historical error:', e);
        }
    }

    function drawHistoricalChart(canvasId, data, field, label) {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;

        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        const padding = { top: 20, right: 10, bottom: 30, left: 45 };

        ctx.clearRect(0, 0, w, h);

        const chartW = w - padding.left - padding.right;
        const chartH = h - padding.top - padding.bottom;

        // Gather all values to find max
        const allVals = [];
        ['today', 'yesterday', 'week_avg', 'avg_7d'].forEach(key => {
            (data[key] || []).forEach(h => {
                const v = h[field] ?? (field === 'rf_station_count' ? (h.station_count || 0) : 0);
                allVals.push(field.includes('distance') && window.convertDist ? window.convertDist(v) : v);
            });
        });
        const maxVal = Math.max(...allVals, 1);

        // Axes
        ctx.strokeStyle = '#30363d';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padding.left, padding.top);
        ctx.lineTo(padding.left, h - padding.bottom);
        ctx.lineTo(w - padding.right, h - padding.bottom);
        ctx.stroke();

        // Line series config
        const series = [
            { key: (data.week_avg ? 'week_avg' : 'avg_7d'), color: '#484f58', width: 1, dash: [4, 4], label: '7d avg' },
            { key: 'yesterday', color: '#d29922', width: 1.5, dash: [], label: 'Yesterday' },
            { key: 'today', color: '#58a6ff', width: 2, dash: [], label: 'Today' },
        ];

        series.forEach(s => {
            const points = data[s.key] || [];
            if (points.length === 0) return;

            ctx.beginPath();
            ctx.strokeStyle = s.color;
            ctx.lineWidth = s.width;
            ctx.setLineDash(s.dash);

            points.forEach((p, i) => {
                let v = p[field] ?? (field === 'rf_station_count' ? (p.station_count || 0) : 0);
                if (field.includes('distance') && window.convertDist) v = window.convertDist(v);
                const x = padding.left + (i / 23) * chartW;
                const y = h - padding.bottom - (v / maxVal) * chartH;
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            });
            ctx.stroke();
            ctx.setLineDash([]);
        });

        // Legend
        let lx = padding.left + 5;
        series.forEach(s => {
            ctx.fillStyle = s.color;
            ctx.fillRect(lx, padding.top - 14, 16, 3);
            ctx.fillStyle = '#8b949e';
            ctx.font = '9px sans-serif';
            ctx.fillText(s.label, lx + 20, padding.top - 10);
            lx += 70;
        });

        // X-axis
        ctx.fillStyle = '#8b949e';
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        for (let i = 0; i < 24; i += 3) {
            const x = padding.left + (i / 23) * chartW;
            ctx.fillText(`${i.toString().padStart(2, '0')}`, x, h - padding.bottom + 14);
        }

        // Y label
        ctx.fillStyle = '#6e7681';
        ctx.font = '10px sans-serif';
        ctx.save();
        ctx.translate(12, h / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.fillText(label, 0, 0);
        ctx.restore();
    }

    // ── Sporadic-E hypothesis ──────────────────────────────────────

    async function loadSporadicE() {
        const statusEl = document.getElementById('es-status');
        const listEl = document.getElementById('es-candidates');
        const hours = document.getElementById('sporadic-e-hours')?.value || 6;
        if (!statusEl) return;

        try {
            const resp = await fetch(`/api/analytics/sporadic-e?hours=${hours}`);
            const data = await resp.json();

            const level = data.es_level || 'none';
            const score = (data.es_score ?? data.max_score ?? 0).toFixed(0);
            const minDistance = data.min_distance_km || 300;
            const maxObserved = data.max_observed_distance_km || 0;
            const rfCount = data.rf_station_count || 0;
            const qualifyingCount = data.qualifying_distance_count || 0;

            const levelConfig = {
                likely: { color: '#f85149', icon: '⚡' },
                possible: { color: '#d29922', icon: '⚡' },
                unlikely: { color: '#484f58', icon: '—' },
                none: { color: '#30363d', icon: '—' }
            };
            const cfg = levelConfig[level] || levelConfig.none;

            let html = `<div class="es-card" style="border-left: 4px solid ${cfg.color};">`;
            html += `<div class="es-level" style="color:${cfg.color};">${cfg.icon} ${level.toUpperCase()}</div>`;
            html += `<div class="es-score">Heuristic score: ${score}/100</div>`;
            html += `<p>${_esc(data.interpretation || "Unconfirmed propagation hypothesis")}</p>`;
            html += `<div class="es-score">Analyzed ${rfCount} RF station${rfCount === 1 ? '' : 's'} over ${data.hours_analyzed || hours}h &middot; strongest ${window.formatDist(maxObserved)} &middot; Es gate ${window.formatDist(minDistance)}</div>`;
            if (rfCount === 0) {
                html += '<div class="es-detail">No RF stations with distance data were heard in this window.</div>';
            } else if (qualifyingCount === 0) {
                html += '<div class="es-detail">No stations reached the minimum distance used for Sporadic-E candidates.</div>';
            } else if (!data.candidates || data.candidates.length === 0) {
                html += '<div class="es-detail">Long-distance stations were present, but none reached the candidate score threshold after path-quality weighting.</div>';
            }
            html += `</div>`;
            statusEl.innerHTML = html;

            if (listEl && data.candidates && data.candidates.length > 0) {
                let chtml = '<h4>Candidate Stations</h4>';
                chtml += '<div class="es-candidate-list">';
                data.candidates.forEach(c => {
                    const tierLabels = {
                        direct_rf: 'direct RF',
                        single_hop_rf: '1-hop RF',
                        multi_hop_rf: 'multi-hop RF'
                    };
                    const tier = tierLabels[c.path_tier] || 'RF';
                    const confidence = c.path_confidence != null ? ` · ${Math.round(c.path_confidence * 100)}%` : '';
                    chtml += `<div class="es-candidate-item">`;
                    chtml += `<span class="es-c-call">${_esc(c.callsign)}</span>`;
                    chtml += `<span class="es-c-dist">${window.formatDist(c.distance_km)}</span>`;
                    const candidateScore = c.es_score ?? c.score ?? 0;
                    chtml += `<span class="es-c-score">score ${candidateScore} · ${tier}${confidence}</span>`;
                    chtml += `</div>`;
                });
                chtml += '</div>';
                listEl.innerHTML = chtml;
            } else if (listEl && data.strongest_stations && data.strongest_stations.length > 0) {
                let chtml = '<h4>Strongest RF Stations Analyzed</h4>';
                chtml += '<div class="es-candidate-list">';
                data.strongest_stations.forEach(c => {
                    chtml += `<div class="es-candidate-item">`;
                    chtml += `<span class="es-c-call">${_esc(c.callsign)}</span>`;
                    chtml += `<span class="es-c-dist">${window.formatDist(c.distance_km || 0)}</span>`;
                    chtml += `<span class="es-c-score">${c.packet_count || 0} pkt</span>`;
                    chtml += `</div>`;
                });
                chtml += '</div>';
                listEl.innerHTML = chtml;
            } else if (listEl) {
                listEl.innerHTML = '';
            }
        } catch (e) {
            statusEl.innerHTML = '<div class="analytics-empty">Failed to load Es data.</div>';
            console.error('Sporadic-E error:', e);
        }
    }

    // ── First Heard Log ───────────────────────────────────────────

    async function loadFirstHeard() {
        const hours = document.getElementById('first-heard-hours')?.value || 24;
        const directOnly = document.getElementById('first-heard-direct-only')?.checked || false;
        const container = document.getElementById('first-heard-list');
        if (!container) return;

        try {
            const resp = await fetch(`/api/first-heard?hours=${hours}&direct_only=${directOnly ? 'true' : 'false'}`);
            const data = await resp.json();

            if (!data.log || data.log.length === 0) {
                container.innerHTML = `<div class="analytics-empty">${directOnly ? 'No new direct RF stations heard in this time window.' : 'No new stations heard in this time window.'}</div>`;
                return;
            }

            let html = '<div class="first-heard-table">';
            html += '<div class="fh-header"><span class="fh-time">Time</span><span class="fh-call">Station</span><span class="fh-dist">Distance</span><span class="fh-path">Path</span></div>';

            data.log.forEach(entry => {
                const time = new Date(entry.timestamp * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
                const dist = entry.distance_km ? window.formatDist(entry.distance_km) : '—';
                const pathLabel = entry.source === 'rf'
                    ? (entry.is_direct ? 'Direct RF' : (_esc(entry.path || 'Digipeated RF')))
                    : 'APRS-IS';
                const pathClass = entry.source === 'rf' && entry.is_direct ? 'direct' : 'relayed';
                html += `<div class="fh-row">`;
                html += `<span class="fh-time">${time}</span>`;
                html += `<span class="fh-call">${_esc(entry.callsign)}</span>`;
                html += `<span class="fh-dist">${dist}</span>`;
                html += `<span class="fh-path ${pathClass}" title="${_esc(entry.path || '')}">${pathLabel}</span>`;
                html += `</div>`;
            });

            html += '</div>';
            container.innerHTML = html;
        } catch (e) {
            container.innerHTML = '<div class="analytics-empty">Failed to load first heard data.</div>';
            console.error('First heard error:', e);
        }
    }

    // ── Weather Graphs ────────────────────────────────────────────

    async function loadWeatherGraphs() {
        const hours = document.getElementById('weather-analytics-hours')?.value || 24;
        const summary = document.getElementById('weather-analytics-summary');
        try {
            const resp = await fetch(`/api/analytics/weather?hours=${hours}`);
            const data = await resp.json();
            const samples = data.samples || [];
            lastWeatherSamples = samples;
            Object.entries(WEATHER_CHARTS).forEach(([canvasId, args]) => {
                drawWeatherLineChart(canvasId, samples, ...args);
            });
            if (summary) {
                const sources = [...new Set(samples.map(s => s.source).filter(Boolean))].slice(0, 6);
                summary.textContent = samples.length
                    ? `${samples.length} weather sample${samples.length === 1 ? '' : 's'} from ${sources.join(', ')}`
                    : 'No weather samples in this time window.';
            }
            loadWeatherMesh();
        } catch (e) {
            console.error('Weather analytics error:', e);
            if (summary) summary.textContent = 'Failed to load weather graphs.';
        }
    }

    async function loadWeatherMesh() {
        const container = document.getElementById('weather-mesh-list');
        if (!container) return;
        const hours = Math.min(48, Number(document.getElementById('weather-analytics-hours')?.value || 24));
        const radius = Number(document.getElementById('weather-mesh-radius')?.value || 320);
        try {
            const response = await fetch(`/api/analytics/weather-mesh?hours=${hours}&radius_km=${radius}`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            const stations = data.stations || [];
            if (!stations.length) {
                container.innerHTML = '<div class="analytics-empty">No APRS weather reports with usable nearby positions in this window.</div>';
                return;
            }
            const trend = (value, suffix = '') => {
                if (value == null || Math.abs(Number(value)) < .05) return 'steady';
                return `${Number(value) > 0 ? '▲' : '▼'} ${Math.abs(Number(value)).toFixed(1)}${suffix}`;
            };
            container.innerHTML = stations.map(station => {
                const age = station.age_seconds < 60 ? `${station.age_seconds}s` : `${Math.round(station.age_seconds / 60)}m`;
                const temp = station.temperature_f == null ? '--' : (window.formatTempF ? window.formatTempF(station.temperature_f) : `${Math.round(station.temperature_f)}°F`);
                const wind = station.wind_speed_mph == null ? '--' : (window.formatWindMph ? window.formatWindMph(station.wind_speed_mph) : `${Math.round(station.wind_speed_mph)} mph`);
                const gust = station.wind_gust_mph == null ? '' : ` · gust ${window.formatWindMph ? window.formatWindMph(station.wind_gust_mph) : `${Math.round(station.wind_gust_mph)} mph`}`;
                const distance = station.distance_km == null ? 'position unavailable' : window.formatDist(station.distance_km, 0);
                return `<article class="weather-mesh-card ${station.stale ? 'stale' : ''}">
                    <div class="weather-mesh-title"><strong>${_esc(station.callsign)}</strong><span>${_esc(String(station.source || '').toUpperCase())} · ${age} ago</span></div>
                    <div class="weather-mesh-values">
                        <span><small>Temperature</small><b>${_esc(temp)}</b><em>${trend(station.temperature_trend_f, '°F')}</em></span>
                        <span><small>Wind</small><b>${_esc(wind)}</b><em>${_esc(gust || trend(station.wind_trend_mph, ' mph'))}</em></span>
                        <span><small>Pressure</small><b>${station.pressure_mb == null ? '--' : `${Number(station.pressure_mb).toFixed(1)} mb`}</b><em>${trend(station.pressure_trend_mb, ' mb')}</em></span>
                        <span><small>Humidity</small><b>${station.humidity == null ? '--' : `${Math.round(station.humidity)}%`}</b><em>${_esc(distance)}</em></span>
                    </div>
                    <div class="weather-mesh-quality"><span>Data confidence ${station.reliability_score}/100</span><span>${station.path ? _esc(station.path) : 'Direct/unknown path'}</span></div>
                </article>`;
            }).join('');
        } catch (error) {
            console.error('Weather mesh error:', error);
            container.innerHTML = '<div class="analytics-empty">Failed to load the APRS weather mesh.</div>';
        }
    }

    function drawWeatherLineChart(canvasId, samples, field, title, unit, color = '#58a6ff') {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = '#e6edf3';
        ctx.font = '700 13px sans-serif';
        ctx.fillText(title, 10, 18);

        const points = (samples || [])
            .filter(s => s[field] !== undefined && s[field] !== null && Number.isFinite(Number(s[field])))
            .map(s => ({ t: Number(s.timestamp || 0), v: Number(s[field]) }));
        if (!points.length) {
            ctx.fillText('No data', 10, h / 2);
            return;
        }

        const pad = { left: 38, right: 12, top: 28, bottom: 24 };
        const minT = Math.min(...points.map(p => p.t));
        const maxT = Math.max(...points.map(p => p.t));
        let minV = Math.min(...points.map(p => p.v));
        let maxV = Math.max(...points.map(p => p.v));
        if (minV === maxV) {
            minV -= 1;
            maxV += 1;
        }
        const chartW = w - pad.left - pad.right;
        const chartH = h - pad.top - pad.bottom;
        const xFor = (t) => pad.left + ((t - minT) / Math.max(1, maxT - minT)) * chartW;
        const yFor = (v) => pad.top + (1 - ((v - minV) / (maxV - minV))) * chartH;

        ctx.fillStyle = 'rgba(139, 148, 158, 0.08)';
        ctx.fillRect(pad.left, pad.top, chartW, chartH);

        ctx.strokeStyle = 'rgba(139, 148, 158, 0.2)';
        ctx.lineWidth = 1;
        for (let i = 1; i <= 3; i += 1) {
            const y = pad.top + (chartH / 4) * i;
            ctx.beginPath();
            ctx.moveTo(pad.left, y);
            ctx.lineTo(pad.left + chartW, y);
            ctx.stroke();
        }

        ctx.strokeStyle = 'rgba(139, 148, 158, 0.45)';
        ctx.beginPath();
        ctx.moveTo(pad.left, pad.top);
        ctx.lineTo(pad.left, pad.top + chartH);
        ctx.lineTo(pad.left + chartW, pad.top + chartH);
        ctx.stroke();

        const lineGradient = ctx.createLinearGradient(pad.left, 0, pad.left + chartW, 0);
        lineGradient.addColorStop(0, color);
        lineGradient.addColorStop(1, '#ffd33d');

        const fillGradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + chartH);
        fillGradient.addColorStop(0, `${color}66`);
        fillGradient.addColorStop(1, `${color}08`);

        ctx.beginPath();
        points.forEach((p, i) => {
            const x = xFor(p.t);
            const y = yFor(p.v);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.lineTo(xFor(points[points.length - 1].t), pad.top + chartH);
        ctx.lineTo(xFor(points[0].t), pad.top + chartH);
        ctx.closePath();
        ctx.fillStyle = fillGradient;
        ctx.fill();

        ctx.strokeStyle = 'rgba(1, 4, 9, 0.85)';
        ctx.lineWidth = 6;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        points.forEach((p, i) => {
            const x = xFor(p.t);
            const y = yFor(p.v);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();

        ctx.strokeStyle = lineGradient;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        points.forEach((p, i) => {
            const x = xFor(p.t);
            const y = yFor(p.v);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();

        const step = Math.max(1, Math.ceil(points.length / 18));
        points.forEach((p, i) => {
            if (i % step !== 0 && i !== points.length - 1) return;
            const x = xFor(p.t);
            const y = yFor(p.v);
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(x, y, 3.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#0d1117';
            ctx.lineWidth = 1.5;
            ctx.stroke();
        });

        ctx.fillStyle = '#e6edf3';
        ctx.font = '700 10px sans-serif';
        ctx.fillText(`${Math.round(maxV * 10) / 10}${unit}`, 4, pad.top + 4);
        ctx.fillText(`${Math.round(minV * 10) / 10}${unit}`, 4, pad.top + chartH);
    }

    async function showWeatherDashboard() {
        const hours = document.getElementById('weather-analytics-hours')?.value || 24;
        document.querySelector('.weather-dashboard-backdrop')?.remove();

        let samples = lastWeatherSamples || [];
        let weather = null;
        try {
            const [weatherResp, analyticsResp] = await Promise.all([
                fetch('/api/weather').catch(() => null),
                fetch(`/api/analytics/weather?hours=${hours}`),
            ]);
            weather = weatherResp ? await weatherResp.json() : null;
            const analytics = await analyticsResp.json();
            samples = analytics.samples || samples;
            lastWeatherSamples = samples;
        } catch (e) {
            console.error('Weather dashboard load failed:', e);
        }

        const current = weather?.current || newestWeatherSample(samples) || {};
        const location = weather?.location || {};
        const mapCenter = dashboardLocation(location);
        const source = current.location_name || current.location_code || current.source || 'Weather station';
        const sampleCount = samples.length;
        const updated = current.timestamp
            ? new Date(current.timestamp * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            : 'Live';

        const temp = numberOrNull(current.temperature_f);
        const humidity = numberOrNull(current.humidity);
        const pressure = numberOrNull(current.pressure_mb);
        const wind = numberOrNull(current.wind_speed_mph);
        const gust = numberOrNull(current.wind_gusts_mph ?? current.wind_gust_mph);
        const rain = numberOrNull(current.precipitation_in ?? current.rain_1h_in);
        const dew = calculateDewPointF(temp, humidity);
        const heatIndex = calculateHeatIndexF(temp, humidity);
        const records = maxWeatherRecords(samples);
        const forecast = Array.isArray(weather?.forecast) ? weather.forecast.slice(0, 5) : [];

        const backdrop = document.createElement('div');
        backdrop.className = 'weather-dashboard-backdrop';
        backdrop.innerHTML = `
            <div class="weather-dashboard-pane" role="dialog" aria-modal="true">
                <div class="weather-dashboard-header">
                    <div>
                        <div class="weather-dashboard-title">Weather Dashboard</div>
                        <div class="weather-dashboard-subtitle">${_esc(source)} · ${sampleCount} sample${sampleCount === 1 ? '' : 's'} · ${_esc(updated)}</div>
                    </div>
                    <button type="button" class="weather-dashboard-close" aria-label="Close">x</button>
                </div>
                <div class="weather-dashboard-body">
                    <div class="weather-dashboard-status">
                        ${statusTile('Conditions', current.description || '--')}
                        ${statusTile('Feels Like', formatTempValue(current.feels_like_f ?? heatIndex))}
                        ${statusTile('Wind Direction', current.wind_direction_label || (current.wind_direction != null ? `${Math.round(current.wind_direction)} deg` : '--'))}
                        ${statusTile('Rain 1h', rain != null ? (window.formatRainIn ? window.formatRainIn(rain) : `${rain.toFixed(2)} in`) : '--')}
                    </div>
                    <div class="weather-dashboard-grid">
                        <div class="weather-dashboard-map-card">
                            <div class="weather-card-title">Regional Radar</div>
                            <div id="weather-dashboard-map"></div>
                            <div class="weather-map-caption">${_esc(mapCenter.label)}</div>
                        </div>
                        ${gaugeTile('Temperature', formatTempValue(temp), temp, -20, 115, '#ff7b72', dew != null ? `Dew point ${formatTempValue(dew)}` : 'Current air temperature')}
                        ${gaugeTile('Humidity', humidity != null ? `${Math.round(humidity)}%` : '--', humidity, 0, 100, '#58a6ff', humidityCaption(humidity))}
                        ${gaugeTile('Pressure', pressure != null ? `${Math.round(pressure)} mb` : '--', pressure, 960, 1040, '#d2a8ff', pressureCaption(pressure))}
                        ${gaugeTile('Wind', wind != null ? (window.formatWindMph ? window.formatWindMph(wind) : `${Math.round(wind)} mph`) : '--', wind, 0, 80, '#3fb950', gust != null ? `Gust ${window.formatWindMph ? window.formatWindMph(gust) : `${Math.round(gust)} mph`}` : 'Sustained wind')}
                        <div class="weather-dashboard-records">
                            <div class="weather-card-title">Recorded Maximums</div>
                            <div class="weather-record-grid">
                                ${recordTile('Max Temp', records.temperature_f, (v) => formatTempValue(v))}
                                ${recordTile('Max Wind', records.wind_speed_mph, (v) => window.formatWindMph ? window.formatWindMph(v) : `${Math.round(v)} mph`)}
                                ${recordTile('Max Gust', records.wind_gusts_mph, (v) => window.formatWindMph ? window.formatWindMph(v) : `${Math.round(v)} mph`)}
                                ${recordTile('Max Humidity', records.humidity, (v) => `${Math.round(v)}%`)}
                            </div>
                        </div>
                        <div class="weather-dashboard-chart">
                            <canvas id="weather-dashboard-temp" width="520" height="230"></canvas>
                        </div>
                        <div class="weather-dashboard-chart">
                            <canvas id="weather-dashboard-pressure" width="520" height="230"></canvas>
                        </div>
                        <div class="weather-dashboard-summary">
                            <h4>Station Summary</h4>
                            <div class="weather-summary-list">
                                ${summaryRow('Comfort', comfortLabel(temp, humidity))}
                                ${summaryRow('Heat Index', formatTempValue(heatIndex))}
                                ${summaryRow('Dew Point', formatTempValue(dew))}
                                ${summaryRow('Samples Window', `${hours}h`)}
                                ${summaryRow('Data Sources', [...new Set(samples.map(s => s.source).filter(Boolean))].slice(0, 4).join(', ') || source)}
                            </div>
                        </div>
                        <div class="weather-dashboard-chart">
                            <canvas id="weather-dashboard-wind" width="520" height="230"></canvas>
                        </div>
                        <div class="weather-dashboard-forecast">
                            <div class="weather-card-title">5-Day Forecast</div>
                            <div class="weather-forecast-grid">
                                ${forecast.length ? forecast.map(forecastTile).join('') : '<div class="weather-map-caption">Forecast unavailable for this location.</div>'}
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        const close = () => backdrop.remove();
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop || e.target.closest('.weather-dashboard-close')) close();
        });
        document.addEventListener('keydown', function onKey(e) {
            if (e.key === 'Escape') {
                close();
                document.removeEventListener('keydown', onKey);
            }
        });
        document.body.appendChild(backdrop);
        initWeatherDashboardMap(mapCenter, weather?.map_overlays || {});
        drawWeatherLineChart('weather-dashboard-temp', samples, 'temperature_f', 'Temperature Trend', 'F', '#ff7b72');
        drawWeatherLineChart('weather-dashboard-pressure', samples, 'pressure_mb', 'Pressure Trend', 'mb', '#d2a8ff');
        drawWeatherLineChart('weather-dashboard-wind', samples, 'wind_speed_mph', 'Wind Trend', 'mph', '#3fb950');
    }

    function newestWeatherSample(samples) {
        return [...(samples || [])].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))[0] || null;
    }

    function dashboardLocation(location) {
        const stationLat = numberOrNull(window.pvMap?.myPosition?.lat);
        const stationLon = numberOrNull(window.pvMap?.myPosition?.lng);
        if (stationLat != null && stationLon != null) {
            const callsign = window.pvMap?.myCallsign || window.pvApp?.config?.station?.callsign;
            return {
                lat: stationLat,
                lon: stationLon,
                label: callsign ? `${callsign} station` : 'My station',
                configured: true,
            };
        }

        const lat = numberOrNull(location.latitude);
        const lon = numberOrNull(location.longitude);
        return {
            lat: lat ?? 39.8,
            lon: lon ?? -98.5,
            label: location.name || (lat != null && lon != null ? `${lat.toFixed(3)}, ${lon.toFixed(3)}` : 'Regional US view'),
            configured: lat != null && lon != null,
        };
    }

    function numberOrNull(value) {
        const n = Number(value);
        return Number.isFinite(n) ? n : null;
    }

    function maxWeatherRecords(samples) {
        const fields = {
            temperature_f: ['temperature_f'],
            wind_speed_mph: ['wind_speed_mph'],
            wind_gusts_mph: ['wind_gusts_mph', 'wind_gust_mph'],
            humidity: ['humidity'],
        };
        const result = {};
        Object.entries(fields).forEach(([key, aliases]) => {
            (samples || []).forEach((sample) => {
                const value = aliases.map((alias) => numberOrNull(sample[alias])).find((v) => v != null);
                if (value == null) return;
                if (!result[key] || value > result[key].value) {
                    result[key] = {
                        value,
                        timestamp: sample.timestamp,
                        source: sample.source,
                    };
                }
            });
        });
        return result;
    }

    function recordTile(label, record, formatter) {
        if (!record) {
            return `<div class="weather-record-tile"><span>${_esc(label)}</span><strong>--</strong><em>No samples</em></div>`;
        }
        const time = record.timestamp
            ? new Date(record.timestamp * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            : 'Unknown time';
        return `
            <div class="weather-record-tile">
                <span>${_esc(label)}</span>
                <strong>${_esc(formatter(record.value))}</strong>
                <em>${_esc(time)}${record.source ? ` · ${_esc(record.source)}` : ''}</em>
            </div>
        `;
    }

    function forecastTile(day) {
        const date = day.date
            ? new Date(`${day.date}T12:00:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
            : '--';
        const hi = numberOrNull(day.temp_max_f);
        const lo = numberOrNull(day.temp_min_f);
        const wind = numberOrNull(day.wind_speed_mph);
        const precip = numberOrNull(day.precipitation_probability);
        return `
            <div class="weather-forecast-tile">
                <div class="weather-forecast-day">${_esc(date)}</div>
                <div class="weather-forecast-icon">${_esc(day.icon || '')}</div>
                <div class="weather-forecast-desc">${_esc(day.description || '--')}</div>
                <div class="weather-forecast-temp">${hi != null ? Math.round(hi) : '--'} / ${lo != null ? Math.round(lo) : '--'} F</div>
                <div class="weather-forecast-meta">${wind != null ? `${Math.round(wind)} mph wind` : '--'} · ${precip != null ? `${Math.round(precip)}% precip` : '--'}</div>
            </div>
        `;
    }

    async function initWeatherDashboardMap(center, overlayConfig = {}) {
        const el = document.getElementById('weather-dashboard-map');
        if (!el || typeof L === 'undefined') return;
        const lat = center.lat;
        const lon = center.lon;
        const map = L.map(el, {
            center: [lat, lon],
            zoom: center.configured ? 7 : 4,
            zoomControl: false,
            attributionControl: true,
            dragging: false,
            scrollWheelZoom: false,
            doubleClickZoom: false,
            boxZoom: false,
            keyboard: false,
        });
        L.tileLayer('/api/map-tiles/{z}/{x}/{y}', {
            maxZoom: 19,
            attribution: '&copy; OpenStreetMap contributors',
        }).addTo(map);
        L.circleMarker([lat, lon], {
            radius: 6,
            color: '#58a6ff',
            fillColor: '#58a6ff',
            fillOpacity: 0.9,
            weight: 2,
        }).addTo(map);

        await addDashboardRadar(map, overlayConfig);
        setTimeout(() => map.invalidateSize(), 50);
    }

    async function addDashboardRadar(map, overlayConfig = {}) {
        const provider = overlayConfig.radar_provider || 'rainviewer';
        const opacity = Math.max(0.15, Math.min(0.85, Number(overlayConfig.radar_opacity) || 0.55));
        if (provider !== 'rainviewer') {
            if (provider === 'iem_nexrad') {
                L.tileLayer.wms('https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q.cgi', {
                    layers: 'nexrad-n0q-900913',
                    format: 'image/png',
                    transparent: true,
                    opacity,
                    attribution: 'Radar: Iowa State IEM',
                }).addTo(map);
            }
            return;
        }

        try {
            const data = await fetch('https://api.rainviewer.com/public/weather-maps.json').then((resp) => resp.json());
            const host = data?.host;
            const frames = (data?.radar?.past || []).slice(-6);
            if (!host || !frames.length) return;
            const layers = frames.map((frame, idx) => {
                const layer = L.tileLayer(`${host}${frame.path}/512/{z}/{x}/{y}/6/1_1.png`, {
                    opacity: idx === frames.length - 1 ? opacity : 0,
                    maxZoom: 19,
                    maxNativeZoom: 7,
                    attribution: 'Radar: RainViewer',
                }).addTo(map);
                return layer;
            });
            if (layers.length > 1) {
                let idx = layers.length - 1;
                const timer = setInterval(() => {
                    if (!document.body.contains(map.getContainer())) {
                        clearInterval(timer);
                        return;
                    }
                    layers[idx].setOpacity(0);
                    idx = (idx + 1) % layers.length;
                    layers[idx].setOpacity(opacity);
                }, 650);
            }
        } catch (e) {
            console.warn('Dashboard radar unavailable:', e);
        }
    }

    function gaugeTile(label, value, rawValue, min, max, color, caption) {
        const n = numberOrNull(rawValue);
        const pct = n == null ? 0 : Math.max(0, Math.min(1, (n - min) / (max - min)));
        return `
            <div class="weather-gauge">
                <div class="weather-gauge-label">${_esc(label)}</div>
                <div class="weather-gauge-ring" style="--pct:${Math.round(pct * 360)}deg;--gauge-color:${color};">
                    <div class="weather-gauge-value">${_esc(value)}</div>
                </div>
                <div class="weather-gauge-caption">${_esc(caption || '')}</div>
            </div>
        `;
    }

    function statusTile(label, value) {
        return `<div class="weather-status-tile"><div class="weather-status-label">${_esc(label)}</div><div class="weather-status-value">${_esc(value)}</div></div>`;
    }

    function summaryRow(label, value) {
        return `<div class="weather-summary-row"><span>${_esc(label)}</span><strong>${_esc(value || '--')}</strong></div>`;
    }

    function formatTempValue(value) {
        const n = numberOrNull(value);
        if (n == null) return '--';
        return window.formatTempF ? window.formatTempF(n) : `${Math.round(n)} F`;
    }

    function calculateDewPointF(tempF, humidity) {
        if (tempF == null || humidity == null || humidity <= 0) return null;
        const tempC = (tempF - 32) * 5 / 9;
        const gamma = Math.log(humidity / 100) + (17.62 * tempC) / (243.12 + tempC);
        return ((243.12 * gamma) / (17.62 - gamma)) * 9 / 5 + 32;
    }

    function calculateHeatIndexF(tempF, humidity) {
        if (tempF == null || humidity == null || tempF < 80) return tempF;
        return -42.379 + 2.04901523 * tempF + 10.14333127 * humidity
            - 0.22475541 * tempF * humidity - 0.00683783 * tempF * tempF
            - 0.05481717 * humidity * humidity + 0.00122874 * tempF * tempF * humidity
            + 0.00085282 * tempF * humidity * humidity - 0.00000199 * tempF * tempF * humidity * humidity;
    }

    function comfortLabel(tempF, humidity) {
        if (tempF == null || humidity == null) return '--';
        if (tempF >= 90 && humidity >= 55) return 'Hot and humid';
        if (tempF <= 35) return 'Cold';
        if (humidity >= 80) return 'Very humid';
        if (humidity <= 25) return 'Dry';
        if (tempF >= 65 && tempF <= 80) return 'Comfortable';
        return 'Moderate';
    }

    function humidityCaption(humidity) {
        if (humidity == null) return 'Relative humidity';
        if (humidity >= 80) return 'Saturated air, fog or rain possible';
        if (humidity <= 30) return 'Dry air';
        return 'Relative humidity';
    }

    function pressureCaption(pressure) {
        if (pressure == null) return 'Sea-level pressure';
        if (pressure < 1000) return 'Lower pressure pattern';
        if (pressure > 1025) return 'Higher pressure pattern';
        return 'Near standard pressure';
    }

    function showWeatherGraphPopout(canvasId) {
        const config = WEATHER_CHARTS[canvasId];
        if (!config) return;

        document.querySelector('.graph-popout-backdrop')?.remove();
        const backdrop = document.createElement('div');
        backdrop.className = 'graph-popout-backdrop';
        backdrop.innerHTML = `
            <div class="graph-popout" role="dialog" aria-modal="true">
                <div class="graph-popout-header">
                    <div class="graph-popout-title">${_esc(config[1])}</div>
                    <button type="button" class="graph-popout-close" aria-label="Close">x</button>
                </div>
                <canvas id="weather-popout-chart" width="920" height="460"></canvas>
            </div>
        `;
        const close = () => backdrop.remove();
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop || e.target.closest('.graph-popout-close')) close();
        });
        document.addEventListener('keydown', function onKey(e) {
            if (e.key === 'Escape') {
                close();
                document.removeEventListener('keydown', onKey);
            }
        });
        document.body.appendChild(backdrop);
        drawWeatherLineChart('weather-popout-chart', lastWeatherSamples, ...config);
    }

    // ── Data Export ───────────────────────────────────────────────

    async function exportData(type, format) {
        try {
            const url = `/api/export/${type}?fmt=${format}`;
            if (format === 'csv') {
                window.open(url, '_blank');
                return;
            }
            const resp = await fetch(url);
            const data = await resp.json();
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = `${type}.json`;
            link.click();
            URL.revokeObjectURL(link.href);
        } catch (e) {
            console.error('Export error:', e);
            alert('Export failed — check console for details.');
        }
    }

    // ── Helpers ────────────────────────────────────────────────

    function _esc(str) {
        if (!str) return '';
        // Also escapes quotes, so the result is safe inside attribute values.
        return String(str).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    // ── Public API ─────────────────────────────────────────────

    window.pvAnalytics = {
        init,
        loadAllData,
        loadLeaderboard,
        loadHeatmap,
        loadReliability,
        loadBestTimes,
        loadAlerts,
        loadAnomaly,
        loadBearingSectors,
        loadHistorical,
        loadSporadicE,
        loadFirstHeard,
        loadWeatherGraphs,
        loadWeatherMesh,
        showWeatherDashboard,
        exportData,
        showSection(sectionId, persist = true) {
            setActiveSection(sectionId, persist);
            loadSectionData(sectionId);
        },
    };

})();
