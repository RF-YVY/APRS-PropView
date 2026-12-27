/**
 * Main application — initializes all components and wires them together.
 */

(function () {
    'use strict';

    // ── State ──────────────────────────────────────────────────
    let serverConfig = null;
    let uptimeStart = 0;
    const SETTINGS_COLLAPSE_KEY = 'pvSettingsCollapsed';
    const UI_STATE_KEY = 'pvDesktopUIState';
    const UPDATE_BANNER_DISMISS_KEY = 'pvUpdateBannerDismissed';
    const MANUAL_BEACON_MODE_KEY = 'pvManualBeaconMode';
    const DEFAULT_UI_MODE = 'dark';
    const DEFAULT_UI_SKIN = 'standard';
    const DEFAULT_UI_ACCENT = 'blue';
    const DEFAULT_UI_DENSITY = 'compact';
    const DASHBOARD_PANEL_DEFAULTS = {
        weather: true,
        lightning: true,
        alerts: true,
        'source-health': true,
        'watched-paths': true,
        'space-weather': true,
    };
    const UI_ACCENT_COLORS = {
        blue: '#58a6ff',
        cyan: '#39d5ff',
        green: '#3fb950',
        amber: '#d29922',
        purple: '#bc8cff',
        red: '#f85149',
    };
    const ALERT_AUDIO_SLOTS = window.pvAlertAudio?.slots || [];
    const ALERT_AUDIO_FIELD_BY_KEY = window.pvAlertAudio?.fieldByKey || {};
    const RF_PORT_TYPES = {
        serial: 'Serial KISS/TNC2',
        tcp: 'TCP Server',
    };
    const ELEVATED_EVENT_CHOICES = [
        'Tornado Warning',
        'Tornado Watch',
        'Severe Thunderstorm Warning',
        'Severe Thunderstorm Watch',
        'Flash Flood Warning',
        'Flood Warning',
        'Winter Storm Warning',
        'Special Weather Statement',
    ];
    const PHG_HEIGHT_FEET = [10, 20, 40, 80, 160, 320, 640, 1280, 2560, 5120];
    let lastStatus = null;
    let manualBeaconPending = false;
    let liveSyncPending = false;
    let updateCheckPending = false;
    let gpsWatchId = null;
    let lastGpsPost = 0;
    let settingsLoading = false;
    let settingsDirty = false;
    let lastNonSettingsTab = 'tab-rf';
    let aprsIsPasscodeConfigured = false;
    let pendingAlertRecommendations = null;
    let headerNotifications = [];
    let unreadNotifications = 0;
    let terminalModeInitialized = false;
    let terminalMapVisible = false;
    let terminalRefreshTimer = null;
    let radioNeedleTimer = null;
    const MAX_HEADER_NOTIFICATIONS = 50;

    async function loadConfig(force) {
        if (force || !window.pvConfigPromise) {
            window.pvConfigPromise = fetch('/api/config')
                .then((resp) => {
                    if (!resp.ok) throw new Error(`Config request failed: ${resp.status}`);
                    return resp.json();
                })
                .then((cfg) => {
                    serverConfig = cfg;
                    applyUnitSystem(cfg.web?.unit_system || window.pvUnitSystem || 'imperial', false);
                    return cfg;
                })
                .catch((err) => {
                    window.pvConfigPromise = null;
                    throw err;
                });
        }
        const cfg = await window.pvConfigPromise;
        serverConfig = cfg;
        return cfg;
    }

    async function loadBrowserOptions() {
        await window.pvOperator.ready;
        if (!window.pvOperator.authenticated) return;
        const select = document.getElementById('cfg-web-launch-browser');
        if (!select) return;
        const saved = serverConfig?.web?.launch_browser || '';
        try {
            const resp = await fetch('/api/browsers');
            if (!resp.ok) throw new Error(`Browser request failed: ${resp.status}`);
            const data = await resp.json();
            const browsers = Array.isArray(data.browsers) ? data.browsers : [];
            select.innerHTML = '';
            browsers.forEach((browser) => {
                if (!browser || browser.id === undefined) return;
                const option = document.createElement('option');
                option.value = browser.id || '';
                option.textContent = browser.name || browser.id || 'System Default';
                select.appendChild(option);
            });
            if (!select.querySelector('option[value=""]')) {
                const option = document.createElement('option');
                option.value = '';
                option.textContent = 'System Default';
                select.prepend(option);
            }
            if (saved && !select.querySelector(`option[value="${CSS.escape(saved)}"]`)) {
                const option = document.createElement('option');
                option.value = saved;
                option.textContent = `${saved} (not found)`;
                select.appendChild(option);
            }
            select.value = saved;
        } catch (err) {
            console.warn('Browser discovery failed:', err);
            select.innerHTML = '<option value="none">Do not open automatically</option><option value="">System Default</option>';
            if (saved) {
                const option = document.createElement('option');
                option.value = saved;
                option.textContent = `${saved} (saved)`;
                select.appendChild(option);
                select.value = saved;
            }
        }
    }

    window.pvConfigPromise = loadConfig(false);

    // ── Distance unit helpers (mi / km) ────────────────────────
    // Default to imperial; persisted in localStorage and overridden by saved config.
    window.pvUnitSystem = localStorage.getItem('pvUnitSystem') || (localStorage.getItem('pvDistUnit') === 'km' ? 'metric' : 'imperial');
    window.pvDistUnit = window.pvUnitSystem === 'metric' ? 'km' : 'mi';
    const KM_TO_MI = 0.621371;
    const MPH_TO_MS = 0.44704;
    const IN_TO_MM = 25.4;

    /** Convert km to the active display unit. */
    window.convertDist = function (km) {
        if (km == null) return null;
        return window.pvDistUnit === 'mi' ? km * KM_TO_MI : km;
    };

    /** Format km as a display string in the active unit. */
    window.formatDist = function (km, decimals) {
        if (decimals === undefined) decimals = 1;
        if (km == null || km === 0) return 'N/A';
        const val = window.pvDistUnit === 'mi' ? km * KM_TO_MI : km;
        return `${val.toFixed(decimals)} ${window.pvDistUnit}`;
    };

    /** Format a numeric bearing as an 8-point compass label. */
    window.formatBearing = function (heading) {
        if (heading == null || Number.isNaN(Number(heading))) return '';
        const sectors = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
        const normalized = ((Number(heading) % 360) + 360) % 360;
        return sectors[Math.floor((normalized + 22.5) / 45) % 8];
    };

    /** Return the current unit label ('mi' or 'km'). */
    window.distLabel = function () { return window.pvDistUnit; };

    window.applyUnitSystem = applyUnitSystem;

    /** Toggle the distance unit and refresh all displays. */
    window.toggleDistUnit = function () {
        applyUnitSystem(window.pvUnitSystem === 'metric' ? 'imperial' : 'metric', true);
    };

    /** Convert a km value to the active unit for settings fields that store in km. */
    window.distToDisplay = function (km) {
        return window.pvDistUnit === 'mi' ? Math.round(km * KM_TO_MI) : km;
    };

    /** Convert a display-unit value back to km for settings fields. */
    window.displayToDist = function (val) {
        return window.pvDistUnit === 'mi' ? val / KM_TO_MI : val;
    };

    window.formatTempF = function (tempF, decimals = 0) {
        if (tempF == null || Number.isNaN(Number(tempF))) return '--';
        const value = window.pvUnitSystem === 'metric' ? (Number(tempF) - 32) * 5 / 9 : Number(tempF);
        const unit = window.pvUnitSystem === 'metric' ? '°C' : '°F';
        return `${value.toFixed(decimals)}${unit}`;
    };

    window.formatWindMph = function (mph, decimals = 0) {
        if (mph == null || Number.isNaN(Number(mph))) return '--';
        const value = window.pvUnitSystem === 'metric' ? Number(mph) * MPH_TO_MS : Number(mph);
        const unit = window.pvUnitSystem === 'metric' ? 'm/s' : 'mph';
        return `${value.toFixed(decimals)} ${unit}`;
    };

    window.formatRainIn = function (inches, decimals) {
        if (inches == null || Number.isNaN(Number(inches))) return '--';
        if (window.pvUnitSystem === 'metric') {
            return `${(Number(inches) * IN_TO_MM).toFixed(decimals ?? 1)} mm`;
        }
        return `${Number(inches).toFixed(decimals ?? 2)} in`;
    };

    function applyUnitSystem(system, persist) {
        const normalized = system === 'metric' ? 'metric' : 'imperial';
        window.pvUnitSystem = normalized;
        window.pvDistUnit = normalized === 'metric' ? 'km' : 'mi';
        if (persist) {
            localStorage.setItem('pvUnitSystem', normalized);
            localStorage.setItem('pvDistUnit', window.pvDistUnit);
        }
        setVal('cfg-unit-system', normalized);
        _refreshAllDistanceDisplays();
        window.pvWeather?.rerender?.();
        window.pvMap?.refreshOpenPopups?.();
    }

    async function loadHeaderBrandVersion() {
        const versionEl = document.querySelector('.header-brand-version');
        if (!versionEl) return;
        try {
            const response = await fetch('/api/version');
            const data = await response.json();
            const version = data.version || '';
            if (version) {
                versionEl.textContent = `v${version}`;
                document.querySelector('.header-brand')?.setAttribute(
                    'aria-label',
                    `APRS PropView version ${version}`
                );
            }
        } catch (e) {
            if (versionEl.textContent.includes('__APP_VERSION__')) {
                versionEl.textContent = '';
            }
        }
    }

    /** Refresh every distance-related display after a unit toggle. */
    function _refreshAllDistanceDisplays() {
        const u = window.pvDistUnit;
        // Update all .dist-unit spans
        document.querySelectorAll('.dist-unit').forEach(el => { el.textContent = u; });
        // Update distance filter dropdowns (values stay in km, labels change)
        const miLabels = { '50': '31 mi', '100': '62 mi', '200': '124 mi', '500': '311 mi' };
        const kmLabels = { '50': '50 km', '100': '100 km', '200': '200 km', '500': '500 km' };
        const labels = u === 'mi' ? miLabels : kmLabels;
        document.querySelectorAll('#rf-dist-filter option, #is-dist-filter option').forEach(opt => {
            if (labels[opt.value]) opt.textContent = labels[opt.value];
        });
        // Re-render station lists
        if (window.pvStations) window.pvStations.render();
        // Refresh map legend
        if (window.pvMap) window.pvMap.refreshLegend();
        window.pvMap?.refreshOpenPopups?.();
    }

    // ── Initialize ─────────────────────────────────────────────

    document.addEventListener('DOMContentLoaded', () => {
        initUIThemeControls();
        initHeaderDetails();
        initMapControlGroups();
        initDashboardPanelPreferences();
        loadHeaderBrandVersion();

        // Apply saved distance unit to all labels
        _refreshAllDistanceDisplays();

        // Init tab switching
        initTabs();
        document.addEventListener('click', (e) => {
            if (e.target?.closest?.('#btn-close-settings')) {
                e.preventDefault();
                closeSettingsPane();
            }
        }, true);
        document.querySelector('.tab-btn.active')?.dispatchEvent(new Event('click'));

        // Organize settings UI before control bindings are attached
        window.pvAlertAudio?.init({
            getVal,
            setVal,
            markSettingsDirty,
            showSystemNotification,
            getServerConfig: () => serverConfig,
        });
        initSettingsOrganizer();
        initSettingsDescriptions();
        initGuidedEmptyStates();

        // Init station manager
        window.pvStations.init();

        // Init map (will be re-centered once we get config)
        window.pvMap.init();

        // Init APRS icon picker
        window.pvIconPicker.init();

        // Init analytics module
        window.pvAnalytics.init();

        // Init messaging module
        window.pvMessages.init();

        // Init weather module
        window.pvWeather.init();
        initWeatherSettingsUi();
        initPhgCalculator();
        initWxNowControls();
        initStatusDxControls();
        initScheduledPacketControls();
        initAlertTestControls();
        initWatchedPathBuilder();
        initRfPortsControls();
        initUpdateCheckerUi();
        initGpsControls();
        initMapSearch();
        initSettingsImportExport();
        initClubDisplayControls();
        initBeaconPreviewControls();
        initSettingsDirtyTracking();
        initHeaderNotifications();
        loadTransmitHistory();

        // Wire up WebSocket events
        wireWebSocket();

        // Sidebar toggle
        initSidebarToggle();
        initManualBeaconButton();

        // Force callsign field to uppercase on input
        document.getElementById('cfg-callsign')?.addEventListener('input', (e) => {
            const start = e.target.selectionStart;
            const end = e.target.selectionEnd;
            e.target.value = e.target.value.toUpperCase();
            e.target.setSelectionRange(start, end);
        });

        // Connect WebSocket
        window.pvWebSocket.connect();

        // Start uptime timer
        setInterval(updateUptime, 1000);

        // Refresh relative station timestamps without rebuilding whole lists
        setInterval(() => {
            window.pvStations.refreshRelativeTimes();
        }, 15000);
        setInterval(() => {
            window.pvStations.render();
        }, 60000);

        // Periodically ghost stale markers (every 30s)
        window._ghostMinutes = 60; // default, overwritten by loadSettings
        window._expireMinutes = 0; // default, overwritten by loadSettings
        setInterval(() => {
            window.pvMap?.ghostStaleMarkers(window._ghostMinutes);
            window.pvMap?.updateObservedRange();
        }, 15000);
        setInterval(loadTransmitHistory, 30000);

        // Periodically expire stale stations (every 60s)
        setInterval(() => {
            if (window._expireMinutes > 0) {
                window.pvMap?.expireStaleStations(window._expireMinutes);
            }
        }, 30000);

        setInterval(() => {
            if (!document.hidden && (!window.pvWebSocket?.isConnected || Date.now() - (window._lastFullSync || 0) > 300000)) refreshLiveData();
        }, 30000);

        window.addEventListener('beforeunload', (e) => {
            if (!settingsDirty) return;
            e.preventDefault();
            e.returnValue = '';
        });
    });

    // ── Tab switching ──────────────────────────────────────────

    function _activateDesktopTab(tabId, persist = true) {
        if (['tab-settings', 'tab-messages'].includes(tabId) && !window.pvOperator?.authenticated) tabId = 'tab-rf';
        const btn = document.querySelector(`.tab-btn[data-tab="${tabId}"]`);
        if (!btn) return;

        // Keep the viewport overlay outside the sidebar's clipping/compositing
        // ancestors (WebKit can otherwise clip its fixed-position descendants).
        const settings = document.getElementById('tab-settings');
        if (settings && settings.parentElement !== document.body) {
            document.body.appendChild(settings);
        }

        if (tabId !== 'tab-settings' && tabId !== 'tab-messages') {
            lastNonSettingsTab = tabId;
        }

        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(tabId)?.classList.add('active');
        document.body.classList.toggle('settings-pane-open', tabId === 'tab-settings');
        document.body.classList.toggle('messages-pane-open', tabId === 'tab-messages');

        if (persist) {
            const uiState = _loadUIState();
            uiState.activeTab = tabId;
            _saveUIState(uiState);
        }

        const panel = document.getElementById('side-panel');
        if (panel?.classList.contains('collapsed')) {
            panel.classList.remove('collapsed');
            const toggle = document.getElementById('sidebar-toggle');
            if (toggle) toggle.textContent = '>';
            if (toggle) toggle.textContent = '\u25b6';
            if (toggle) toggle.textContent = '>';
            setTimeout(() => window.pvMap?.map?.invalidateSize(), 300);
        }
    }

    function closeSettingsPane() {
        _activateDesktopTab(lastNonSettingsTab || 'tab-rf');
    }
    window.pvCloseSettingsPane = closeSettingsPane;

    function closeMessagesPane() {
        _activateDesktopTab(lastNonSettingsTab || 'tab-rf');
    }
    window.pvCloseMessagesPane = closeMessagesPane;

    function initTabs() {
        window.pvActivateTab = _activateDesktopTab;

        document.querySelectorAll('.tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                _activateDesktopTab(btn.dataset.tab);
                return;
                // Deactivate all
                document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
                document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
                // Activate selected
                btn.classList.add('active');
                document.getElementById(tabId)?.classList.add('active');

                // If sidebar was collapsed, expand it
                const panel = document.getElementById('side-panel');
                if (panel?.classList.contains('collapsed')) {
                    panel.classList.remove('collapsed');
                    const toggle = document.getElementById('sidebar-toggle');
                    if (toggle) toggle.textContent = '▶';
                    setTimeout(() => window.pvMap?.map?.invalidateSize(), 300);
                }
            });
        });

        const settingsHash = location.hash.match(/^#settings\/([a-z-]+)$/);
        const savedTab = _loadUIState().activeTab;
        if (settingsHash) {
            _activateDesktopTab('tab-settings', false);
        } else if (savedTab && document.getElementById(savedTab)) {
            _activateDesktopTab(savedTab, false);
        }

        window.addEventListener('hashchange', () => {
            const match = location.hash.match(/^#settings\/([a-z-]+)$/);
            if (!match) return;
            _activateDesktopTab('tab-settings', false);
            window.pvActivateSettingsCategory?.(match[1], false);
        });
    }

    // ── Sidebar toggle ─────────────────────────────────────────

    function initSidebarToggle() {
        const toggle = document.getElementById('sidebar-toggle');
        const panel = document.getElementById('side-panel');
        if (!toggle || !panel) return;

        toggle.addEventListener('click', () => {
            const isCollapsed = panel.classList.contains('collapsed');
            if (isCollapsed) {
                // Expanding: keep tab content hidden until width transition finishes
                panel.classList.remove('collapsed');
                toggle.textContent = '▶';
                // Show tabs after width transition completes (250ms + buffer)
                setTimeout(() => {
                    panel.querySelectorAll('.tab-bar, .tab-content').forEach(el => el.style.removeProperty('display'));
                    window.pvMap?.map?.invalidateSize();
                }, 280);
            } else {
                // Collapsing
                panel.classList.add('collapsed');
                toggle.textContent = '◀';
                setTimeout(() => window.pvMap?.map?.invalidateSize(), 300);
            }
        });
    }

    function initSettingsOrganizer() {
        const panel = document.querySelector('.settings-panel');
        if (!panel) return;

        reorderSettingsSections(panel);
        const collapsed = new Set(_loadCollapsedSettings());
        const sections = Array.from(panel.querySelectorAll('.settings-section'));
        if (!sections.length) return;
        const utilityGrid = panel.querySelector('.settings-utility-grid');
        const bottomActions = Array.from(panel.children).find((el) => el.classList?.contains('settings-actions'));
        const categories = [
            { key: 'overview', title: 'Overview', summary: 'Checklist, backups, transmit history', sections: [] },
            { key: 'station', title: 'Station & Location', summary: 'Identity, GPS, beaconing', sections: ['station', 'smart-beaconing'] },
            { key: 'radio', title: 'Radio & TNC', summary: 'RF ports, digi, IGate, APRS-IS', sections: ['rf-ports', 'digipeater', 'igate', 'aprsis'] },
            { key: 'aprs', title: 'APRS', summary: 'Bulletins, objects, status, WXnow', sections: ['bulletins', 'aprs-objects', 'status-dx', 'wxnow'] },
            { key: 'tracking', title: 'Tracking & Callsigns', summary: 'Retention, blocklist, callbook, messages', sections: ['tracking', 'messaging'] },
            { key: 'propagation', title: 'Propagation', summary: 'Scoring, watched VHF paths, and supporting context', sections: ['propagation', 'watched-paths'] },
            { key: 'alerts', title: 'Alerts & Weather', summary: 'Weather, lightning, watched-location alerts, and notification delivery', sections: ['weather', 'watched-alerts', 'alerts'] },
            { key: 'display', title: 'Map & Display', summary: 'Map tiles, theme, visualizations, units, and club display', sections: ['appearance', 'web', 'visualizations', 'club-display'] },
            { key: 'security', title: 'Security', summary: 'Optional user login and password', sections: ['security'] },
            { key: 'integrations', title: 'Integrations', summary: 'MQTT and Home Assistant', sections: ['mqtt'] },
        ];
        const categoryBySection = new Map();
        categories.forEach((category) => {
            category.sections.forEach((key) => categoryBySection.set(key, category.key));
        });
        sections.forEach((section) => {
            section.dataset.settingsCategory = categoryBySection.get(section.dataset.settingsKey) || 'integrations';
        });

        const toolbar = document.createElement('div');
        toolbar.className = 'settings-toolbar';
        toolbar.innerHTML = `
            <div class="settings-toolbar-search">
                <input type="search" class="settings-search-input" placeholder="Search settings" aria-label="Search settings">
            </div>
            <select class="settings-category-select" aria-label="Settings category"></select>
            <div class="settings-toolbar-actions">
                <button type="button" class="settings-toolbar-btn" data-settings-action="expand">Expand</button>
                <button type="button" class="settings-toolbar-btn" data-settings-action="collapse">Collapse</button>
                <button type="button" class="settings-toolbar-btn" data-settings-action="clear-search">Clear Search</button>
            </div>
        `;

        const searchInput = toolbar.querySelector('.settings-search-input');
        const categorySelect = toolbar.querySelector('.settings-category-select');
        const quickNav = document.createElement('div');
        quickNav.className = 'settings-quicknav';
        quickNav.setAttribute('aria-label', 'Settings categories');
        const workspace = document.createElement('div');
        workspace.className = 'settings-workspace';
        const content = document.createElement('div');
        content.className = 'settings-category-content';
        const categoryHeader = document.createElement('div');
        categoryHeader.className = 'settings-category-header';
        categoryHeader.innerHTML = `
            <div>
                <h2 class="settings-category-heading"></h2>
                <p class="settings-category-summary"></p>
            </div>
            <div class="settings-task-launcher" aria-label="Common setup tasks">
                <button type="button" data-settings-task="radio">Set Up Radio</button>
                <button type="button" data-settings-task="aprsis">Connect APRS-IS</button>
                <button type="button" data-settings-task="weather">Weather &amp; Lightning</button>
                <button type="button" data-settings-task="alerts">Configure Alerts</button>
                <button type="button" data-settings-task="club-display">Club Display</button>
                <button type="button" data-settings-task="station">Mobile Operation</button>
            </div>
        `;
        const contextPanel = document.createElement('aside');
        contextPanel.className = 'settings-context-panel';
        contextPanel.setAttribute('aria-label', 'Settings category help');
        const sectionRefs = [];
        const noResults = document.createElement('div');
        noResults.className = 'settings-no-results';
        noResults.textContent = 'No settings matched that search.';

        sections.forEach((section, index) => {
            const heading = section.querySelector('h3');
            if (!heading) return;

            const key = section.dataset.settingsKey || `section-${index}`;
            section.dataset.settingsKey = key;
            const title = heading.textContent.trim();
            const summary = (section.dataset.summary || '').trim();
            section.dataset.searchText = `${title} ${summary} ${section.textContent}`.toLowerCase();

            const header = document.createElement('div');
            header.className = 'settings-section-header';

            const titleWrap = document.createElement('div');
            const titleEl = document.createElement('h3');
            titleEl.textContent = title;
            titleWrap.appendChild(titleEl);

            const headerActions = document.createElement('div');
            headerActions.className = 'settings-section-header-actions';
            const reset = document.createElement('button');
            reset.type = 'button';
            reset.className = 'settings-section-reset';
            reset.textContent = 'Reset Section';
            reset.title = 'Restore this section to its last saved values';
            reset.addEventListener('click', () => resetSettingsSection(section));

            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'settings-section-toggle';
            toggle.addEventListener('click', () => {
                section.classList.toggle('collapsed');
                _syncSettingsSectionState(section, toggle, collapsed);
                _saveCollapsedSettings(collapsed);
            });

            header.appendChild(titleWrap);
            if (key !== 'security') headerActions.appendChild(reset);
            headerActions.appendChild(toggle);
            header.appendChild(headerActions);

            const body = document.createElement('div');
            body.className = 'settings-section-body';
            Array.from(section.childNodes).forEach((node) => {
                if (node !== heading) body.appendChild(node);
            });

            section.innerHTML = '';
            section.appendChild(header);
            section.appendChild(body);

            if (collapsed.has(key)) section.classList.add('collapsed');
            _syncSettingsSectionState(section, toggle, collapsed, false);
            content.appendChild(section);
            sectionRefs.push({ section, toggle, key, title, summary });
        });

        categories.forEach((category) => {
            const navBtn = document.createElement('button');
            navBtn.type = 'button';
            navBtn.className = 'settings-quicknav-btn';
            navBtn.dataset.settingsCategory = category.key;
            navBtn.innerHTML = `
                <span class="settings-quicknav-copy">
                    <span class="settings-quicknav-title">${_escapeHTML(category.title)}</span>
                    <span class="settings-quicknav-desc">${_escapeHTML(category.summary)}</span>
                </span>
                <span class="settings-category-dirty-dot" aria-hidden="true"></span>
            `;
            navBtn.addEventListener('click', () => activateSettingsCategory(category.key));
            quickNav.appendChild(navBtn);

            const option = document.createElement('option');
            option.value = category.key;
            option.textContent = `${category.title} - ${category.summary}`;
            categorySelect.appendChild(option);
        });
        categorySelect.addEventListener('change', () => activateSettingsCategory(categorySelect.value));

        if (utilityGrid) {
            utilityGrid.dataset.settingsCategory = 'overview';
            content.prepend(utilityGrid);
        }
        content.prepend(noResults);
        content.prepend(categoryHeader);
        workspace.appendChild(quickNav);
        workspace.appendChild(content);
        workspace.appendChild(contextPanel);

        function updateSettingsContext(categoryKey) {
            const category = categories.find((item) => item.key === categoryKey) || categories[0];
            const categorySections = sectionRefs.filter(({ section }) =>
                section.dataset.settingsCategory === category.key
            );
            const dirtySections = sectionRefs.filter(({ section }) =>
                section.classList.contains('settings-section-dirty')
            );
            const heading = categoryHeader.querySelector('.settings-category-heading');
            const summary = categoryHeader.querySelector('.settings-category-summary');
            if (heading) heading.textContent = category.title;
            if (summary) summary.textContent = category.summary;

            const includedItems = category.key === 'overview'
                ? '<li>First-run checklist</li><li>Settings backup and restore</li><li>Recent transmit history</li>'
                : categorySections.map(({ key, title, summary: sectionSummary }) => `
                    <li>
                        <button type="button" data-settings-section-link="${_escapeHTML(key)}">
                            <strong>${_escapeHTML(title)}</strong>
                            <span>${_escapeHTML(sectionSummary)}</span>
                        </button>
                    </li>
                `).join('');
            const changedItems = dirtySections.length
                ? dirtySections.map(({ title, section }) => `
                    <li>
                        <button type="button" data-settings-dirty-link="${_escapeHTML(section.dataset.settingsKey)}">
                            ${_escapeHTML(title)}
                        </button>
                    </li>
                `).join('')
                : '<li class="settings-context-empty">No unsaved changes</li>';

            contextPanel.innerHTML = `
                <section>
                    <h3>In This Category</h3>
                    <ul class="settings-context-list">${includedItems}</ul>
                </section>
                <section>
                    <h3>Modified Sections</h3>
                    <ul class="settings-context-list settings-context-modified">${changedItems}</ul>
                </section>
                <section class="settings-context-tip">
                    <h3>Working With Settings</h3>
                    <p>Changes pulse yellow until saved. Reset Section restores the last saved values for that section.</p>
                </section>
            `;
        }

        contextPanel.addEventListener('click', (e) => {
            const button = e.target.closest('[data-settings-section-link], [data-settings-dirty-link]');
            if (!button) return;
            const key = button.dataset.settingsSectionLink || button.dataset.settingsDirtyLink;
            const ref = sectionRefs.find((item) => item.key === key);
            if (!ref) return;
            const category = ref.section.dataset.settingsCategory;
            activateSettingsCategory(category);
            ref.section.classList.remove('collapsed');
            _syncSettingsSectionState(ref.section, ref.toggle, collapsed);
            ref.section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });

        function activateSettingsCategory(categoryKey, updateUrl = true) {
            const validKey = categories.some((category) => category.key === categoryKey) ? categoryKey : 'overview';
            const activeCategory = categories.find((category) => category.key === validKey) || categories[0];
            const searching = !!searchInput.value.trim();
            searchInput.value = '';
            noResults.classList.remove('visible');
            sections.forEach((section) => {
                section.classList.remove('settings-hidden');
                section.classList.toggle('settings-category-inactive', section.dataset.settingsCategory !== validKey);
            });
            if (utilityGrid) utilityGrid.classList.toggle('settings-category-inactive', validKey !== 'overview');
            quickNav.querySelectorAll('.settings-quicknav-btn').forEach((btn) => {
                btn.classList.toggle('active', btn.dataset.settingsCategory === validKey);
            });
            categorySelect.value = validKey;
            const uiState = _loadUIState();
            uiState.settingsCategory = validKey;
            _saveUIState(uiState);
            panel.dataset.activeSettingsCategory = validKey;
            const actionContext = document.getElementById('settings-current-context');
            if (actionContext) actionContext.textContent = activeCategory.title;
            content.scrollTop = 0;
            updateSettingsContext(validKey);
            if (updateUrl && !searching) {
                history.replaceState(null, '', `${location.pathname}${location.search}#settings/${validKey}`);
            }
        }
        window.pvActivateSettingsCategory = activateSettingsCategory;
        window.pvRefreshSettingsContext = () => {
            updateSettingsContext(panel.dataset.activeSettingsCategory || 'overview');
        };

        categoryHeader.querySelector('.settings-task-launcher')?.addEventListener('click', (event) => {
            const button = event.target.closest('[data-settings-task]');
            if (!button) return;
            const taskTargets = {
                radio: ['radio', 'rf-ports'],
                aprsis: ['radio', 'aprsis'],
                weather: ['alerts', 'weather'],
                alerts: ['alerts', 'alerts'],
                'club-display': ['display', 'club-display'],
                station: ['station', 'station'],
            };
            const [categoryKey, sectionKey] = taskTargets[button.dataset.settingsTask] || [];
            if (!categoryKey) return;
            activateSettingsCategory(categoryKey);
            const ref = sectionRefs.find((item) => item.key === sectionKey);
            if (!ref) return;
            ref.section.classList.remove('collapsed');
            _syncSettingsSectionState(ref.section, ref.toggle, collapsed);
            ref.section.classList.add('usability-focus');
            ref.section.scrollIntoView({ behavior: 'smooth', block: 'start' });
            setTimeout(() => ref.section.classList.remove('usability-focus'), 1900);
        });

        toolbar.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-settings-action]');
            if (!btn) return;

            const visibleRefs = sectionRefs.filter(({ section }) =>
                !section.classList.contains('settings-hidden') &&
                !section.classList.contains('settings-category-inactive')
            );
            if (btn.dataset.settingsAction === 'expand') {
                visibleRefs.forEach(({ section, toggle }) => {
                    section.classList.remove('collapsed');
                    _syncSettingsSectionState(section, toggle, collapsed, false);
                });
                _saveCollapsedSettings(collapsed);
                return;
            }

            if (btn.dataset.settingsAction === 'collapse') {
                visibleRefs.forEach(({ section, toggle }) => {
                    section.classList.add('collapsed');
                    _syncSettingsSectionState(section, toggle, collapsed, false);
                });
                _saveCollapsedSettings(collapsed);
                return;
            }

            if (searchInput) searchInput.value = '';
            sectionRefs.forEach(({ section }) => {
                section.classList.remove('settings-hidden');
            });
            noResults.classList.remove('visible');
            activateSettingsCategory(panel.dataset.activeSettingsCategory || 'overview');
        });

        searchInput?.addEventListener('input', () => {
            const query = searchInput.value.trim().toLowerCase();
            if (!query) {
                activateSettingsCategory(panel.dataset.activeSettingsCategory || 'overview', false);
                return;
            }
            let visibleCount = 0;

            if (utilityGrid) utilityGrid.classList.add('settings-category-inactive');
            const heading = categoryHeader.querySelector('.settings-category-heading');
            const summary = categoryHeader.querySelector('.settings-category-summary');
            if (heading) heading.textContent = 'Search Results';
            if (summary) summary.textContent = `Settings matching "${searchInput.value.trim()}"`;
            sectionRefs.forEach(({ section }) => {
                const matches = !query || (section.dataset.searchText || '').includes(query);
                section.classList.toggle('settings-hidden', !matches);
                section.classList.remove('settings-category-inactive');
                if (matches) visibleCount += 1;
            });

            noResults.classList.toggle('visible', visibleCount === 0);
        });

        panel.insertBefore(toolbar, bottomActions || null);
        panel.insertBefore(workspace, bottomActions || null);
        if (bottomActions) panel.appendChild(bottomActions);

        const hashCategory = location.hash.match(/^#settings\/([a-z-]+)$/)?.[1];
        activateSettingsCategory(hashCategory || _loadUIState().settingsCategory || 'overview', false);
    }

    function captureSettingsSnapshots() {
        document.querySelectorAll('.settings-section').forEach((section) => {
            section._savedSettingsValues = Array.from(section.querySelectorAll('input, select, textarea'))
                .filter((control) => control.id !== 'cfg-is-filter' && !control.hasAttribute('data-local-setting'))
                .map((control) => ({
                    control,
                    value: control.value,
                    checked: control.checked,
                }));
        });
    }

    function resetSettingsSection(section) {
        const snapshot = section?._savedSettingsValues;
        if (!snapshot?.length) return;
        snapshot.forEach(({ control, value, checked }) => {
            if (!control.isConnected) return;
            if (control.type === 'checkbox' || control.type === 'radio') control.checked = checked;
            else control.value = value;
            control.dispatchEvent(new Event('change', { bubbles: true }));
        });
        markSettingsDirty('Section restored to its last saved values. Save Configuration to apply the reset.', section.querySelector('[id^="cfg-"]'));
    }

    function reorderSettingsSections(panel) {
        const order = [
            'station',
            'aprsis',
            'rf-ports',
            'igate',
            'digipeater',
            'appearance',
            'web',
            'visualizations',
            'club-display',
            'smart-beaconing',
            'bulletins',
            'aprs-objects',
            'status-dx',
            'wxnow',
            'weather',
            'watched-alerts',
            'alerts',
            'propagation',
            'tracking',
            'messaging',
            'mqtt',
        ];
        const sections = new Map(
            Array.from(panel.querySelectorAll('.settings-section')).map((section) => [
                section.dataset.settingsKey,
                section,
            ])
        );
        let anchor = panel.querySelector('.settings-section');
        if (!anchor) return;
        [...order].reverse().forEach((key) => {
            const section = sections.get(key);
            if (!section) return;
            panel.insertBefore(section, anchor);
            anchor = section;
        });
    }

    function _syncSettingsSectionState(section, toggle, collapsedSet, updateStorage = true) {
        const key = section.dataset.settingsKey;
        const isCollapsed = section.classList.contains('collapsed');
        toggle.textContent = isCollapsed ? 'Expand' : 'Collapse';
        toggle.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        if (isCollapsed) collapsedSet.add(key);
        else collapsedSet.delete(key);
        if (updateStorage) _saveCollapsedSettings(collapsedSet);
    }

    function _loadCollapsedSettings() {
        try {
            const raw = localStorage.getItem(SETTINGS_COLLAPSE_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    function _saveCollapsedSettings(collapsedSet) {
        localStorage.setItem(SETTINGS_COLLAPSE_KEY, JSON.stringify(Array.from(collapsedSet)));
    }

    function _loadUIState() {
        try {
            const raw = localStorage.getItem(UI_STATE_KEY);
            return raw ? JSON.parse(raw) : {};
        } catch (e) {
            return {};
        }
    }

    function _saveUIState(state) {
        localStorage.setItem(UI_STATE_KEY, JSON.stringify(state || {}));
    }

    function _normalizeUIThemeState(value = {}) {
        const legacyMode = value.uiTheme === 'light' ? 'light' : DEFAULT_UI_MODE;
        const requestedMode = value.mode || value.uiMode;
        const mode = requestedMode === 'light' ? 'light' : (requestedMode === 'dark' ? 'dark' : legacyMode);
        const allowedSkins = new Set(['standard', 'mission-control', 'industrial', 'neon-grid', 'terminal-green', 'radio', 'iview', 'hackr']);
        const requestedSkin = value.skin || value.uiSkin;
        const requestedAccent = value.accent || value.uiAccent;
        const skin = allowedSkins.has(requestedSkin) ? requestedSkin : DEFAULT_UI_SKIN;
        const accent = requestedAccent === 'custom' || UI_ACCENT_COLORS[requestedAccent]
            ? requestedAccent
            : DEFAULT_UI_ACCENT;
        const requestedCustom = value.customAccent || value.uiAccentCustom;
        const customAccent = /^#[0-9a-f]{6}$/i.test(requestedCustom || '')
            ? requestedCustom
            : UI_ACCENT_COLORS[DEFAULT_UI_ACCENT];
        return { mode, skin, accent, customAccent };
    }

    function getUITheme() {
        return _normalizeUIThemeState(_loadUIState());
    }

    function _hexToRgbChannels(hex) {
        const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
        return match
            ? `${parseInt(match[1], 16)}, ${parseInt(match[2], 16)}, ${parseInt(match[3], 16)}`
            : '88, 166, 255';
    }

    window.pvThemeColor = function (token, fallback = '') {
        return getComputedStyle(document.documentElement).getPropertyValue(token).trim() || fallback;
    };

    function ensureTerminalModeElements() {
        if (terminalModeInitialized) return;
        terminalModeInitialized = true;

        const tabLabels = [
            ['tab-rf', '1', 'RF STATIONS'],
            ['tab-is', '2', 'APRS-IS'],
            ['tab-packets', '3', 'PACKETS'],
            ['tab-messages', '4', 'MESSAGES'],
            ['tab-prop', '5', 'PROPAGATION'],
            ['tab-analytics', '6', 'ANALYTICS'],
            ['tab-settings', '7', 'SETTINGS'],
            ['tab-about', '8', 'ABOUT / HELP'],
        ];
        tabLabels.forEach(([tab, key, label]) => {
            const button = document.querySelector(`.tab-btn[data-tab="${tab}"]`);
            if (!button) return;
            button.dataset.terminalKey = key;
            button.dataset.terminalLabel = label;
        });

        document.querySelectorAll('.prop-gauge').forEach((meter) => {
            if (meter.querySelector('.terminal-meter-text')) return;
            const output = document.createElement('div');
            output.className = 'terminal-meter-text';
            meter.appendChild(output);
        });

        const mapPanel = document.getElementById('map-panel');
        if (mapPanel && !document.getElementById('terminal-map-screen')) {
            const screen = document.createElement('section');
            screen.id = 'terminal-map-screen';
            screen.setAttribute('aria-label', 'Terminal station summary');
            screen.innerHTML = `
                <div class="terminal-screen-title">APRS PROPVIEW - OPERATIONS DISPLAY</div>
                <pre id="terminal-screen-output"></pre>
            `;
            mapPanel.insertBefore(screen, document.getElementById('map'));
        }

        if (!document.getElementById('terminal-command-bar')) {
            const commandBar = document.createElement('div');
            commandBar.id = 'terminal-command-bar';
            commandBar.innerHTML = [
                '<span>1-8=Menu</span>',
                '<span>F1=Help</span>',
                '<span>F3=Exit</span>',
                '<span>F5=Refresh</span>',
                '<span>F9=Map/Text</span>',
                '<span>F12=Cancel</span>',
            ].join('');
            document.body.appendChild(commandBar);
        }

        document.addEventListener('keydown', handleTerminalKeydown);
    }

    function terminalFocusedInEditor(target) {
        return !!target?.closest?.('input, select, textarea, [contenteditable="true"]');
    }

    function closeTopTerminalSurface() {
        const visibleModal = Array.from(document.querySelectorAll('.modal-overlay'))
            .find((modal) => getComputedStyle(modal).display !== 'none');
        if (visibleModal) {
            visibleModal.querySelector('.modal-close')?.click();
            return true;
        }
        if (document.getElementById('tab-settings')?.classList.contains('active')) {
            closeSettingsPane();
            return true;
        }
        if (document.getElementById('tab-messages')?.classList.contains('active')) {
            closeMessagesPane();
            return true;
        }
        return false;
    }

    function toggleTerminalMap() {
        terminalMapVisible = !terminalMapVisible;
        document.documentElement.classList.toggle('terminal-map-visible', terminalMapVisible);
        setTimeout(() => window.pvMap?.map?.invalidateSize(), 50);
        updateTerminalScreen();
    }

    function handleTerminalKeydown(event) {
        if (document.documentElement.dataset.uiSkin !== 'terminal-green') return;
        if (terminalFocusedInEditor(event.target) && /^[1-8]$/.test(event.key)) return;
        if (event.ctrlKey || event.altKey || event.metaKey) return;

        const tabByKey = {
            '1': 'tab-rf',
            '2': 'tab-is',
            '3': 'tab-packets',
            '4': 'tab-messages',
            '5': 'tab-prop',
            '6': 'tab-analytics',
            '7': 'tab-settings',
            '8': 'tab-about',
        };
        if (tabByKey[event.key]) {
            event.preventDefault();
            document.querySelector(`.tab-btn[data-tab="${tabByKey[event.key]}"]`)?.click();
            return;
        }

        switch (event.key) {
            case 'F1':
                event.preventDefault();
                document.getElementById('btn-settings-help')?.click();
                break;
            case 'F3':
            case 'F12':
            case 'Escape':
                event.preventDefault();
                closeTopTerminalSurface();
                break;
            case 'F5':
                event.preventDefault();
                refreshLiveData();
                updateTerminalScreen();
                break;
            case 'F9':
                event.preventDefault();
                toggleTerminalMap();
                break;
        }
    }

    function terminalPad(text, length) {
        return String(text ?? '').slice(0, length).padEnd(length, ' ');
    }

    function terminalStationLines() {
        const source = document.querySelector('.tab-content.active .station-list')
            || document.getElementById('rf-station-list');
        const stations = Array.from(source?.querySelectorAll('.station-item') || []).slice(0, 10);
        if (!stations.length) return ['No station records currently displayed.'];
        return stations.map((item) => {
            const call = item.querySelector('.station-call')?.childNodes?.[0]?.textContent?.trim()
                || item.querySelector('.station-call')?.textContent?.trim()
                || 'UNKNOWN';
            const detail = item.querySelector('.station-detail')?.textContent?.trim() || '';
            const distance = item.querySelector('.station-distance')?.textContent?.trim() || '--';
            const age = item.querySelector('.station-time')?.textContent?.trim() || '--';
            return `${terminalPad(call, 12)} ${terminalPad(distance, 12)} ${terminalPad(age, 10)} ${detail.slice(0, 55)}`;
        });
    }

    function updateTerminalMeters() {
        document.querySelectorAll('.prop-gauge').forEach((meter) => {
            const scoreText = meter.querySelector('.prop-score')?.textContent || '';
            const scoreMatch = scoreText.match(/(\d+)(?!.*\d)/);
            const score = Math.max(0, Math.min(100, parseInt(scoreMatch?.[1], 10) || 0));
            const level = meter.querySelector('.prop-level')?.textContent?.trim() || 'NONE';
            const filled = Math.round(score / 10);
            const bar = `${'#'.repeat(filled)}${'.'.repeat(10 - filled)}`;
            const output = meter.querySelector('.terminal-meter-text');
            if (output) output.textContent = `[${bar}] ${String(score).padStart(3, '0')} ${level}`;
        });
    }

    function updateTerminalScreen() {
        if (document.documentElement.dataset.uiSkin !== 'terminal-green') return;
        updateTerminalMeters();
        const output = document.getElementById('terminal-screen-output');
        if (!output) return;
        const call = document.getElementById('station-call')?.textContent?.trim() || 'N0CALL';
        const rfCount = document.getElementById('rf-count-1h')?.textContent?.trim() || '0';
        const isCount = document.getElementById('is-count-1h')?.textContent?.trim() || '0';
        const maxDistance = document.getElementById('max-distance')?.textContent?.trim() || '0';
        const connections = Array.from(document.querySelectorAll('.connection-chip')).map((chip) => {
            const label = chip.querySelector('.chip-label')?.textContent?.trim() || 'LINK';
            const value = chip.querySelector('.chip-value')?.textContent?.trim() || 'UNKNOWN';
            return `${terminalPad(label, 12)} . . . . . . . . : ${value}`;
        });
        output.textContent = [
            `Station profile . . . . . . . . . : ${call}`,
            `RF stations (1h) . . . . . . . . : ${rfCount}`,
            `APRS-IS stations (1h)  . . . . . : ${isCount}`,
            `Maximum distance . . . . . . . . : ${maxDistance} ${window.distLabel?.() || 'mi'}`,
            ...connections,
            '',
            terminalMapVisible ? 'GRAPHICAL MAP DISPLAY ACTIVE - PRESS F9 FOR TEXT.' : 'RECENT STATIONS',
            terminalMapVisible ? '' : 'CALLSIGN     DISTANCE     LAST HEARD SOURCE / DETAIL',
            terminalMapVisible ? '' : '------------ ------------ ---------- -----------------------------------------------',
            ...(terminalMapVisible ? [] : terminalStationLines()),
            '',
            'Press a menu number or click an option.',
        ].join('\n');
    }

    function applyTerminalMode(enabled) {
        ensureTerminalModeElements();
        document.documentElement.classList.toggle('terminal-mode', enabled);
        document.documentElement.classList.toggle('terminal-map-visible', enabled && terminalMapVisible);
        const bar = document.getElementById('terminal-command-bar');
        if (bar) bar.hidden = !enabled;
        if (terminalRefreshTimer) {
            clearInterval(terminalRefreshTimer);
            terminalRefreshTimer = null;
        }
        if (enabled) {
            terminalRefreshTimer = setInterval(updateTerminalScreen, 2000);
            updateTerminalScreen();
        }
    }

    function stopRadioNeedleMotion() {
        if (radioNeedleTimer) {
            clearTimeout(radioNeedleTimer);
            radioNeedleTimer = null;
        }
        document.querySelectorAll('.prop-gauge').forEach((meter) => {
            meter.style.setProperty('--radio-meter-jitter', '0');
        });
    }

    function scheduleRadioNeedleMotion() {
        stopRadioNeedleMotion();
        if (document.documentElement.dataset.uiSkin !== 'radio') return;
        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

        const fluctuate = () => {
            if (document.documentElement.dataset.uiSkin !== 'radio') {
                stopRadioNeedleMotion();
                return;
            }
            document.querySelectorAll('.prop-gauge').forEach((meter) => {
                const score = Number(meter.style.getPropertyValue('--radio-meter-score')) || 0;
                const edgeScale = Math.min(1, score / 12, (100 - score) / 12);
                const amplitude = 1.2 + Math.max(0, edgeScale) * 2.3;
                const jitter = (Math.random() * 2 - 1) * amplitude;
                meter.style.setProperty('--radio-meter-jitter', jitter.toFixed(2));
            });
            radioNeedleTimer = setTimeout(fluctuate, 520 + Math.random() * 680);
        };
        radioNeedleTimer = setTimeout(fluctuate, 350);
    }

    function applyUITheme(themeState) {
        const theme = _normalizeUIThemeState(themeState);
        const isLight = theme.mode === 'light';
        const accentColor = theme.accent === 'custom'
            ? theme.customAccent
            : UI_ACCENT_COLORS[theme.accent];
        const root = document.documentElement;
        document.documentElement.classList.toggle('ui-theme-light', isLight);
        root.dataset.uiMode = theme.mode;
        root.dataset.uiSkin = theme.skin;
        root.dataset.uiAccent = theme.accent;
        root.style.setProperty('--user-accent', accentColor);
        root.style.setProperty('--user-accent-rgb', _hexToRgbChannels(accentColor));

        const metaTheme = document.querySelector('meta[name="theme-color"]');
        if (metaTheme) {
            const computedBackground = getComputedStyle(root).getPropertyValue('--bg-primary').trim();
            metaTheme.setAttribute('content', computedBackground || (isLight ? '#f5f7fa' : '#0d1117'));
        }

        const toggle = document.getElementById('btn-toggle-ui-theme');
        if (toggle) {
            toggle.textContent = isLight ? '☀️' : '🌙';
            toggle.title = isLight ? 'Switch to dark UI' : 'Switch to light UI';
            toggle.setAttribute('aria-label', toggle.title);
        }

        const modeSelect = document.getElementById('cfg-ui-mode');
        const skinSelect = document.getElementById('cfg-ui-skin');
        const accentSelect = document.getElementById('cfg-ui-accent');
        const customInput = document.getElementById('cfg-ui-accent-custom');
        if (modeSelect) modeSelect.value = theme.mode;
        if (skinSelect) skinSelect.value = theme.skin;
        if (accentSelect) accentSelect.value = theme.accent;
        if (customInput) {
            customInput.value = theme.customAccent;
            customInput.disabled = theme.accent !== 'custom';
        }

        window.dispatchEvent(new CustomEvent('pvthemechange', {
            detail: { ...theme, accentColor },
        }));
        applyTerminalMode(theme.skin === 'terminal-green');
        if (theme.skin === 'radio') scheduleRadioNeedleMotion();
        else stopRadioNeedleMotion();
    }

    function applyUIDensity(value, persist = false) {
        const density = ['comfortable', 'compact', 'wallboard'].includes(value)
            ? value
            : DEFAULT_UI_DENSITY;
        document.documentElement.dataset.uiDensity = density;
        const select = document.getElementById('cfg-ui-density');
        if (select) select.value = density;
        if (persist) {
            const uiState = _loadUIState();
            uiState.uiDensity = density;
            _saveUIState(uiState);
        }
        window.dispatchEvent(new CustomEvent('pvuidensitychange', { detail: { density } }));
        requestAnimationFrame(() => window.pvMap?.map?.invalidateSize?.());
    }

    function setUITheme(updates) {
        const uiState = _loadUIState();
        const current = _normalizeUIThemeState(uiState);
        const next = _normalizeUIThemeState({ ...current, ...updates });
        uiState.uiMode = next.mode;
        uiState.uiTheme = next.mode;
        uiState.uiSkin = next.skin;
        uiState.uiAccent = next.accent;
        uiState.uiAccentCustom = next.customAccent;
        _saveUIState(uiState);
        applyUITheme(next);
    }

    function toggleUITheme() {
        const current = getUITheme();
        setUITheme({ mode: current.mode === 'light' ? 'dark' : 'light' });
    }

    function initUIThemeControls() {
        applyUITheme(getUITheme());
        applyUIDensity(_loadUIState().uiDensity || DEFAULT_UI_DENSITY);

        document.getElementById('btn-toggle-ui-theme')?.addEventListener('click', toggleUITheme);
        document.getElementById('cfg-ui-mode')?.addEventListener('change', (e) => {
            setUITheme({ mode: e.target.value });
        });
        document.getElementById('cfg-ui-skin')?.addEventListener('change', (e) => {
            setUITheme({ skin: e.target.value });
        });
        document.getElementById('cfg-ui-accent')?.addEventListener('change', (e) => {
            setUITheme({ accent: e.target.value });
        });
        document.getElementById('cfg-ui-accent-custom')?.addEventListener('input', (e) => {
            setUITheme({ accent: 'custom', customAccent: e.target.value });
        });
        document.getElementById('cfg-ui-density')?.addEventListener('change', (e) => {
            applyUIDensity(e.target.value, true);
        });
        document.getElementById('cfg-unit-system')?.addEventListener('change', (e) => {
            applyUnitSystem(e.target.value, true);
        });
    }

    function initHeaderDetails() {
        const button = document.getElementById('btn-header-details');
        if (!button) return;
        button.addEventListener('click', () => {
            const open = !document.body.classList.contains('header-details-open');
            document.body.classList.toggle('header-details-open', open);
            button.setAttribute('aria-expanded', String(open));
            const label = button.querySelector('span');
            if (label) label.textContent = open ? 'Close Status' : 'Status';
        });
    }

    function initMapControlGroups() {
        const groups = Array.from(document.querySelectorAll('#map-controls .map-control-group'));
        groups.forEach((group) => {
            group.addEventListener('toggle', () => {
                if (!group.open) return;
                groups.forEach((other) => {
                    if (other !== group) other.open = false;
                });
            });
        });
        document.addEventListener('click', (event) => {
            if (event.target.closest('#map-controls')) return;
            groups.forEach((group) => { group.open = false; });
        });
    }

    function applyDashboardPanelPreferences(preferences) {
        const state = { ...DASHBOARD_PANEL_DEFAULTS, ...(preferences || {}) };
        const selectors = {
            weather: '#wx-current',
            lightning: '#lightning-card',
            alerts: '#wx-alerts-container',
            'source-health': '#source-health-control',
            'watched-paths': '#prop-watched-heading, #watched-paths-panel',
            'space-weather': '#space-weather-card, #external-propagation-card, #space-weather-heading, #external-propagation-heading',
        };
        Object.entries(selectors).forEach(([key, selector]) => {
            document.querySelectorAll(selector).forEach((element) => {
                element.classList.toggle('dashboard-panel-user-hidden', state[key] === false);
            });
            const control = document.querySelector(`[data-dashboard-panel="${key}"]`);
            if (control) control.checked = state[key] !== false;
        });
        document.body.classList.toggle('weather-panel-user-hidden', state.weather === false);
        document.body.classList.toggle('lightning-panel-user-hidden', state.lightning === false);
        window.pvMap?.map?.invalidateSize?.();
    }

    function initDashboardPanelPreferences() {
        const uiState = _loadUIState();
        const preferences = { ...DASHBOARD_PANEL_DEFAULTS, ...(uiState.dashboardPanels || {}) };
        applyDashboardPanelPreferences(preferences);
        document.querySelectorAll('[data-dashboard-panel]').forEach((control) => {
            control.addEventListener('change', () => {
                preferences[control.dataset.dashboardPanel] = control.checked;
                const nextState = _loadUIState();
                nextState.dashboardPanels = { ...preferences };
                _saveUIState(nextState);
                applyDashboardPanelPreferences(preferences);
            });
        });
    }

    function initGuidedEmptyStates() {
        const enhance = (root = document) => {
            const candidates = [];
            if (root.matches?.('.analytics-empty:not([data-guided-empty])')) candidates.push(root);
            candidates.push(...(root.querySelectorAll?.('.analytics-empty:not([data-guided-empty])') || []));
            candidates.forEach((empty) => {
                empty.dataset.guidedEmpty = 'true';
                const section = empty.closest('.analytics-section');
                const category = section?.id === 'sec-weather'
                    ? 'alerts'
                    : (section?.id === 'sec-alerts' ? 'alerts' : 'radio');
                const label = section?.id === 'sec-weather'
                    ? 'Open weather settings'
                    : (section?.id === 'sec-alerts' ? 'Configure alerts' : 'Review data sources');
                const action = document.createElement('button');
                action.type = 'button';
                action.className = 'empty-state-action';
                action.textContent = label;
                action.addEventListener('click', () => {
                    if (label === 'Review data sources') {
                        document.getElementById('btn-source-health')?.click();
                        return;
                    }
                    _activateDesktopTab('tab-settings');
                    window.pvActivateSettingsCategory?.(category);
                });
                empty.appendChild(action);
            });
        };
        enhance();
        const observer = new MutationObserver((records) => {
            records.forEach((record) => record.addedNodes.forEach((node) => {
                if (node.nodeType === Node.ELEMENT_NODE) enhance(node);
            }));
        });
        document.querySelectorAll('.analytics-panel, .prop-detail').forEach((panel) => {
            observer.observe(panel, { childList: true, subtree: true });
        });
    }

    function _escapeHTML(text) {
        // Also escapes quotes, so the result is safe inside attribute values.
        return String(text ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    // ── WebSocket event wiring ─────────────────────────────────

    function wireWebSocket() {
        const ws = window.pvWebSocket;

        ws.on('status', (msg) => {
            handleStatus(msg.data);
        });

        ws.on('stats', (msg) => {
            if (msg.data) {
                setTextById('stat-rf-rx', msg.data.rf_rx || 0);
                setTextById('stat-rf-tx', msg.data.rf_tx || 0);
                setTextById('stat-is-rx', msg.data.is_rx || 0);
                setTextById('stat-is-tx', msg.data.is_tx || 0);
                setTextById('stat-digi', msg.data.digipeated || 0);
                setTextById('stat-gated', (msg.data.gated_rf_to_is || 0) + (msg.data.gated_is_to_rf || 0));
            }
        });

        ws.on('initial_stations', (msg) => {
            window.pvStations.loadInitialStations(msg.rf || [], msg.aprs_is || []);
        });

        ws.on('station_update', (msg) => {
            if (msg.station) {
                window.pvStations.updateStation(msg.station);
            }
        });

        ws.on('packet', (msg) => {
            if (msg.data) {
                window.pvStations.addPacket(msg.data);
                window.pvMap?.animatePacketActivity?.(msg.data);
            }
        });

        ws.on('propagation', (msg) => {
            if (msg.data) {
                updatePropagation(msg.data);
                if (window.pvMap) window.pvMap.updateObservedRange(msg.data.timestamp);
            }
        });

        ws.on('gps_location', (msg) => {
            handleGpsStatus(msg.data);
        });

        ws.on('alert', (msg) => {
            if (msg.data) {
                const audioType = msg.data.type === 'watched_path'
                    ? 'regional_watch'
                    : (msg.data.type === 'lightning_proximity' ? 'weather_warning' : msg.data.type);
                window.pvAlertAudio?.play(audioType);
                if (msg.data.type === 'my_station_opening' || msg.data.type === 'regional_watch' || msg.data.type === 'watched_path') {
                    showBandAlertNotification(msg.data);
                } else if (msg.data.message) {
                    showSystemNotification(msg.data.message, 'info');
                }
                window.pvAnalytics.loadAlerts();
            }
        });

        ws.on('first_heard', (msg) => {
            if (msg.data) {
                window.pvAlertAudio?.play('first_heard');
                showSystemNotification(`New station heard: ${msg.data.callsign}`, 'info');
            }
        });

        ws.on('anomaly', (msg) => {
            // Auto-refresh anomaly section if visible
            const anomalySection = document.getElementById('sec-anomaly');
            if (anomalySection && anomalySection.classList.contains('active')) {
                window.pvAnalytics.loadAnomaly();
            }
        });

        ws.on('sporadic_e', (msg) => {
            if (msg.data && msg.data.es_level !== 'none') {
                showSystemNotification(`Possible Sporadic-E — ${msg.data.es_level}`, 'info');
            }
        });

        ws.on('message', (msg) => {
            if (msg.data) {
                if (msg.data.direction === 'rx') {
                    window.pvAlertAudio?.play('message_received');
                    addHeaderNotification({
                        title: `Message from ${msg.data.from || 'unknown'}`,
                        body: msg.data.text || '',
                        type: 'info',
                    });
                }
                window.pvMessages.addMessage(msg.data);
            }
        });

        ws.on('message_ack', (msg) => {
            if (msg.data) {
                window.pvMessages.handleAck(msg.data);
            }
        });

        ws.on('message_rej', (msg) => {
            if (msg.data) {
                window.pvMessages.handleRej(msg.data);
            }
        });

        ws.on('station_removed', (msg) => {
            if (msg.data && msg.data.callsign) {
                window.pvMap?.removeStation(msg.data.callsign, msg.data.source);
                window.pvStations?.removeStation(msg.data.callsign, msg.data.source);
            }
        });

        ws.on('connected', () => {
            window.pvStations?.loadRecentPackets();
            // Fetch propagation history for charts
            fetchPropagationHistory();
            window.pvMessages?.render();
            updateWsIndicator(true);
            updateRfIndicator(lastStatus);
            updateAprsIsIndicator(lastStatus);
        });

        ws.on('disconnected', () => {
            window.pvStations?.render();
            window.pvMessages?.render();
            updateWsIndicator(false);
            updateRfIndicator(lastStatus);
            updateAprsIsIndicator(lastStatus);
        });
    }

    // ── Status handling ────────────────────────────────────────

    function initHeaderNotifications() {
        const wrap = document.getElementById('header-notifications');
        const btn = document.getElementById('btn-header-notifications');
        const clearBtn = document.getElementById('btn-clear-notifications');
        if (!wrap || !btn) return;

        const panel = document.getElementById('notification-panel');
        if (panel) document.body.appendChild(panel);

        const positionPanel = () => {
            if (!panel || panel.hidden) return;
            const rect = btn.getBoundingClientRect();
            const margin = 8;
            const width = Math.min(360, window.innerWidth - margin * 2);
            const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin));
            panel.style.width = `${width}px`;
            panel.style.left = `${left}px`;
            panel.style.right = 'auto';
            panel.style.top = `${Math.min(rect.bottom + 8, window.innerHeight - 120)}px`;
            const availableHeight = Math.max(110, window.innerHeight - rect.bottom - 20);
            panel.style.maxHeight = `${availableHeight}px`;
            panel.querySelector('.notification-list')?.style.setProperty('max-height', `${Math.max(68, availableHeight - 43)}px`);
        };

        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const open = wrap.classList.toggle('open');
            btn.setAttribute('aria-expanded', open ? 'true' : 'false');
            panel?.toggleAttribute('hidden', !open);
            if (open) {
                unreadNotifications = 0;
                renderHeaderNotifications();
                positionPanel();
            }
        });
        clearBtn?.addEventListener('click', (e) => {
            e.stopPropagation();
            headerNotifications = [];
            unreadNotifications = 0;
            renderHeaderNotifications();
        });
        document.addEventListener('click', (e) => {
            if (wrap.contains(e.target) || panel?.contains(e.target)) return;
            wrap.classList.remove('open');
            btn.setAttribute('aria-expanded', 'false');
            panel?.setAttribute('hidden', '');
        });
        window.addEventListener('resize', positionPanel);
        window.addEventListener('scroll', positionPanel, true);
        renderHeaderNotifications();
    }

    function addHeaderNotification({ title, body = '', type = 'info' }) {
        headerNotifications.unshift({
            title: title || 'Notification',
            body,
            type,
            timestamp: Date.now(),
        });
        headerNotifications = headerNotifications.slice(0, MAX_HEADER_NOTIFICATIONS);
        const panelOpen = document.getElementById('header-notifications')?.classList.contains('open');
        if (!panelOpen) unreadNotifications += 1;
        renderHeaderNotifications();
    }

    function renderHeaderNotifications() {
        const list = document.getElementById('notification-list');
        const count = document.getElementById('notification-count');
        const btn = document.getElementById('btn-header-notifications');
        if (count) {
            const shown = Math.min(unreadNotifications, 99);
            count.textContent = String(shown);
            count.hidden = unreadNotifications <= 0;
        }
        btn?.classList.toggle('has-unread', unreadNotifications > 0);
        if (!list) return;
        if (!headerNotifications.length) {
            list.innerHTML = '<div class="notification-empty">No notifications</div>';
            return;
        }
        list.innerHTML = headerNotifications.map((item) => {
            const date = new Date(item.timestamp || Date.now());
            const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            const icon = item.type === 'info' ? 'i' : '!';
            return `
                <div class="notification-item ${_escapeHTML(item.type || 'info')}">
                    <div class="notification-title"><span>${icon}</span><span>${_escapeHTML(item.title)}</span></div>
                    ${item.body ? `<div class="notification-body">${_escapeHTML(item.body)}</div>` : ''}
                    <div class="notification-time">${time}</div>
                </div>
            `;
        }).join('');
    }

    function updateAprsIsIndicator(status) {
        const chip = document.getElementById('aprs-is-chip');
        const chipText = document.getElementById('aprs-is-chip-text');
        if (!chip || !chipText) return;

        const wsConnected = !!window.pvWebSocket?.isConnected;
        const isConnected = !!status?.aprs_is_connected;
        const isVerified = !!status?.aprs_is_verified;

        let state = 'offline';
        let label = 'Offline';

        if (!wsConnected) {
            state = 'reconnecting';
            label = 'Retrying';
        } else if (isConnected && isVerified) {
            state = 'online';
            label = 'Connected';
        } else if (isConnected) {
            state = 'read-only';
            label = 'Read-only';
        } else {
            state = 'offline';
            label = 'Disconnected';
        }

        chip.classList.remove('online', 'read-only', 'reconnecting', 'offline');
        chip.classList.add(state);
        chipText.textContent = label;
    }

    function updateWsIndicator(connected = !!window.pvWebSocket?.isConnected) {
        const chip = document.getElementById('ws-chip');
        const chipText = document.getElementById('ws-chip-text');
        if (!chip || !chipText) return;
        const state = connected ? 'online' : 'reconnecting';
        chip.classList.remove('online', 'partial', 'read-only', 'reconnecting', 'offline');
        chip.classList.add(state);
        chipText.textContent = connected ? 'Connected' : 'Retrying';
        chip.title = connected ? 'WebSocket: connected' : 'WebSocket: reconnecting';
    }

    function updateDxViewLink(source) {
        const link = document.getElementById('dxview-map-link');
        const coordsEl = document.getElementById('dxview-map-coords');
        if (!link) return;
        const station = source?.station || source || {};
        const lat = parseFloat(station.latitude ?? source?.latitude);
        const lon = parseFloat(station.longitude ?? source?.longitude);
        const valid = Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0);
        if (!valid) {
            link.href = 'https://vhf.dxview.org/map?center=34.42,-88.10,7.7';
            link.classList.add('disabled');
            if (coordsEl) coordsEl.textContent = 'Set station location to center DXView';
            return;
        }
        const latText = lat.toFixed(2);
        const lonText = lon.toFixed(2);
        link.href = `https://vhf.dxview.org/map?center=${latText},${lonText},7.7`;
        link.classList.remove('disabled');
        if (coordsEl) coordsEl.textContent = `${latText}, ${lonText}, zoom 7.7`;
    }

    function updateRfIndicator(status) {
        const chip = document.getElementById('rf-chip');
        const chipText = document.getElementById('rf-chip-text');
        if (!chip || !chipText) return;

        const ports = Array.isArray(status?.rf_interfaces) ? status.rf_interfaces : [];
        const wsConnected = !!window.pvWebSocket?.isConnected;
        const connected = ports.filter((port) => !!port.connected).length;
        const activeRetry = ports.some((port) => {
            const state = port.connection_state || '';
            return ['connecting', 'reconnecting'].includes(state);
        });

        let state = 'offline';
        let label = 'Offline';

        if (!wsConnected) {
            state = 'reconnecting';
            label = 'Retrying';
        } else if (!Array.isArray(status?.rf_interfaces)) {
            // Public dashboards receive aggregate RF status without port details.
            state = status?.rf_connected ? 'online' : 'offline';
            label = status?.rf_connected ? 'Connected' : 'Disconnected';
        } else if (!ports.length) {
            state = 'offline';
            label = 'No ports';
        } else if (connected === ports.length) {
            state = 'online';
            label = connected === 1 ? 'Connected' : `${connected}/${ports.length} connected`;
        } else if (connected > 0) {
            state = 'partial';
            label = `${connected}/${ports.length} connected`;
        } else if (activeRetry) {
            state = 'reconnecting';
            label = 'Retrying';
        } else {
            state = 'offline';
            label = 'Disconnected';
        }

        chip.classList.remove('online', 'partial', 'read-only', 'reconnecting', 'offline');
        chip.classList.add(state);
        chipText.textContent = label;
        chip.title = formatRfInterfaceSummary(status);
    }

    function getManualBeaconLabel(beacon) {
        if (!beacon) return 'Waiting for status...';
        if (beacon.can_transmit) {
            if (beacon.rf_available && beacon.aprs_is_available) return 'RF + APRS-IS ready';
            if (beacon.rf_available) return 'RF ready';
            if (beacon.aprs_is_available) return 'APRS-IS ready';
        }
        if (!beacon.has_position) return 'Set station position first';
        if (beacon.aprs_is_connected && !beacon.aprs_is_verified) return 'APRS-IS read-only, RF unavailable';
        return 'No transmit path available';
    }

    function updateManualBeaconControls(status) {
        const btn = document.getElementById('btn-manual-beacon');
        const statusEl = document.getElementById('manual-beacon-status');
        const modeEl = document.getElementById('manual-beacon-mode');
        if (!btn || !statusEl || !modeEl) return;

        const rawBeacon = status?.beacon || null;
        const beacon = rawBeacon ? { ...rawBeacon, rf_available: rawBeacon.rf_tx_available ?? rawBeacon.rf_available } : null;
        const mode = modeEl.value || 'both';
        const canTransmit =
            !!beacon?.has_position &&
            (
                (mode === 'both' && (beacon.rf_available || beacon.aprs_is_available)) ||
                (mode === 'rf' && beacon.rf_available) ||
                (mode === 'aprs_is' && beacon.aprs_is_available)
            );
        let label = getManualBeaconLabel(beacon);
        if (beacon?.has_position) {
            if (mode === 'rf') label = beacon.rf_available ? 'RF ready' : 'RF unavailable';
            if (mode === 'aprs_is') label = beacon.aprs_is_available ? 'APRS-IS ready' : 'APRS-IS unavailable';
        }

        btn.disabled = manualBeaconPending || !canTransmit;
        btn.textContent = manualBeaconPending ? 'Sending Beacon...' : 'Transmit Beacon';
        modeEl.disabled = manualBeaconPending;
        statusEl.textContent = label;
        statusEl.title = beacon?.message || label;
        statusEl.classList.toggle('ready', canTransmit);
        statusEl.classList.toggle('blocked', !!beacon && !canTransmit);
    }

    function formatRfInterfaceSummary(status) {
        const ports = Array.isArray(status?.rf_interfaces) ? status.rf_interfaces : [];
        if (!Array.isArray(status?.rf_interfaces)) {
            return status?.rf_connected ? 'RF TNC: connected' : 'RF TNC: no connection reported';
        }
        if (!ports.length) return 'RF TNC: no ports configured';
        return ports.map((port) => {
            const state = port.connection_state || (port.connected ? 'connected' : 'disconnected');
            const retry = port.next_retry_at
                ? `, retry ${Math.max(0, Math.round(port.next_retry_at - Date.now() / 1000))}s`
                : '';
            const error = port.last_error ? `, ${port.last_error}` : '';
            return `${port.name || 'RF port'}: ${state}${retry}${error}`;
        }).join('\n');
    }

    function notifyRfInterfaceChanges(previous, current) {
        const before = new Map((previous?.rf_interfaces || []).map((port) => [port.name, port]));
        (current?.rf_interfaces || []).forEach((port) => {
            const prior = before.get(port.name);
            const state = port.connection_state || 'disconnected';
            const priorState = prior?.connection_state || (prior?.connected ? 'connected' : 'disconnected');
            const tcpRetryOrError = state === 'reconnecting' || !!port.next_retry_at || !!port.last_error;
            if (!prior || port.connected || !['reconnecting', 'disconnected'].includes(state)) return;
            if (!tcpRetryOrError) return;
            if (!prior.connected && priorState === state) return;
            const detail = port.last_error ? `: ${port.last_error}` : '';
            const message = `${port.name || 'RF port'} ${state}; reconnecting automatically${detail}`;
            addHeaderNotification({
                title: 'RF TCP connection',
                body: message,
                type: 'warning',
            });
            showSystemNotification(message, 'warning');
        });
    }

    async function refreshSystemStatus() {
        try {
            const resp = await fetch('/api/status');
            if (!resp.ok) return;
            handleStatus(await resp.json());
        } catch (e) {
            console.error('Failed to refresh system status:', e);
        }
    }

    function initManualBeaconButton() {
        const btn = document.getElementById('btn-manual-beacon');
        const modeEl = document.getElementById('manual-beacon-mode');
        if (!btn || !modeEl) return;

        const savedMode = localStorage.getItem(MANUAL_BEACON_MODE_KEY);
        if (['both', 'rf', 'aprs_is'].includes(savedMode)) {
            modeEl.value = savedMode;
        }
        updateManualBeaconControls(lastStatus);
        modeEl.addEventListener('change', () => {
            localStorage.setItem(MANUAL_BEACON_MODE_KEY, modeEl.value || 'both');
            updateManualBeaconControls(lastStatus);
        });
        btn.addEventListener('click', async () => {
            if (manualBeaconPending) return;

            manualBeaconPending = true;
            updateManualBeaconControls(lastStatus);

            try {
                const resp = await fetch('/api/beacon/transmit', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ mode: modeEl.value || 'both' }),
                });
                const result = await resp.json();
                if (!resp.ok || !result.success) {
                    throw new Error(result.message || 'Beacon transmit failed.');
                }
                showSystemNotification(result.message || 'Beacon transmitted.', 'success');
                await refreshSystemStatus();
                await loadTransmitHistory();
            } catch (e) {
                showSystemNotification(e.message || 'Beacon transmit failed.', 'error');
            } finally {
                manualBeaconPending = false;
                updateManualBeaconControls(lastStatus);
            }
        });
    }

    function handleStatus(status) {
        if (!status) return;

        const previousStatus = lastStatus;
        lastStatus = status;
        window.pvEvidence?.status(status);
        serverConfig = status;
        syncServerUptime(status);

        // Update station callsign
        const callEl = document.getElementById('station-call');
        if (callEl) callEl.textContent = status.station || 'N0CALL';

        // Update connection indicators
        updateWsIndicator();
        updateRfIndicator(status);
        updateAprsIsIndicator(status);
        updateDxViewLink(status);
        updateManualBeaconControls(status);
        notifyRfInterfaceChanges(previousStatus, status);

        // Update stats
        if (status.stats) {
            setTextById('stat-rf-rx', status.stats.rf_rx || 0);
            setTextById('stat-rf-tx', status.stats.rf_tx || 0);
            setTextById('stat-is-rx', status.stats.is_rx || 0);
            setTextById('stat-is-tx', status.stats.is_tx || 0);
            setTextById('stat-digi', status.stats.digipeated || 0);
            setTextById('stat-gated', (status.stats.gated_rf_to_is || 0) + (status.stats.gated_is_to_rf || 0));
        }

        handleGpsStatus(status.gps);

        // Set map position from configured station when live GPS is not driving the map.
        const gpsCurrent = status.gps?.current;
        const gpsDrivesMap = !!(status.gps?.enabled && status.gps?.map_update_enabled && gpsCurrent);
        if (!gpsDrivesMap && status.latitude && status.longitude && status.latitude !== 0) {
            window.pvMap.setMyPosition(status.latitude, status.longitude, status.station, status.station_info || {});
        }
    }

    function handleGpsStatus(gps) {
        if (!gps) return;
        const current = gps.current;
        const textEl = document.getElementById('gps-status-text');
        if (current) {
            const age = Math.max(0, Math.round(Date.now() / 1000 - (current.timestamp || 0)));
            const applied = current.applied_to_station ? 'station' : 'map';
            if (textEl) {
                textEl.textContent = `${current.source}: ${current.latitude.toFixed(5)}, ${current.longitude.toFixed(5)} (${applied}, ${age}s ago)`;
            }
            if (gps.enabled && gps.map_update_enabled) {
                window.pvMap?.setMyPosition(
                    current.latitude,
                    current.longitude,
                    lastStatus?.station || 'GPS',
                    lastStatus?.station_info || {}
                );
            }
            if (current.applied_to_station) {
                setVal('cfg-latitude', current.latitude.toFixed(5));
                setVal('cfg-longitude', current.longitude.toFixed(5));
                markSettingsDirty('GPS updated station latitude/longitude. Save to keep these coordinates after restart.');
            }
        } else if (textEl) {
            textEl.textContent = gps.source_status?.message || (gps.enabled ? 'Waiting for GPS fix' : 'Disabled');
        }
    }

    // ── Propagation updates ────────────────────────────────────

    function updatePropagation(data) {
        if (!data) return;

        window.pvEvidence?.update(data, lastStatus);
        renderPropagationEvent(data.event);

        // ── My Station meter (direct-heard only) ───────────
        const myScore = data.my_score || 0;
        const myLevel = data.my_level || 'none';
        const myBar = document.getElementById('prop-bar-my');
        if (myBar) {
            myBar.style.width = `${Math.min(myScore, 100)}%`;
            myBar.className = `prop-bar ${myLevel}`;
        }
        setTextById('prop-level-my', data.evidence?.state === 'awaiting_live' ? 'HISTORY' : data.evidence?.state === 'no_data' ? 'NO DATA' : data.evidence?.state === 'stale' ? 'STALE' : myLevel.toUpperCase());
        setTextById('prop-score-my', `Score: ${myScore.toFixed(0)}`);
        document.getElementById('prop-meter-my')?.style.setProperty('--radio-meter-score', Math.min(myScore, 100));

        // ── Regional meter (all RF) ────────────────────────
        const score = data.score || 0;
        const level = data.level || 'none';
        const regBar = document.getElementById('prop-bar-reg');
        if (regBar) {
            regBar.style.width = `${Math.min(score, 100)}%`;
            regBar.className = `prop-bar ${level}`;
        }
        setTextById('prop-level-reg', data.evidence?.state === 'awaiting_live' ? 'HISTORY' : data.evidence?.state === 'no_data' ? 'NO DATA' : data.evidence?.state === 'stale' ? 'STALE' : level.toUpperCase());
        setTextById('prop-score-reg', `Score: ${score.toFixed(0)}`);
        setTextById('header-details-summary', `${myLevel.toUpperCase()} · Regional ${level.toUpperCase()}`);
        document.getElementById('prop-meter-reg')?.style.setProperty('--radio-meter-score', Math.min(score, 100));

        // Header stats
        setTextById('rf-count-1h', data.rf_stations_1h || 0);
        setTextById('is-count-1h', data.is_stations_1h || 0);
        setTextById('max-distance', data.max_distance_km ? window.convertDist(data.max_distance_km).toFixed(0) : '0');

        // Propagation tab cards
        setTextById('prop-rf-1h', data.rf_stations_1h || 0);
        setTextById('prop-direct-1h', data.my_stations_1h || 0);
        setTextById('prop-rf-6h', data.rf_stations_6h || 0);
        setTextById('prop-rf-24h', data.rf_stations_24h || 0);
        setTextById('prop-max-dist', window.formatDist(data.max_distance_km || 0, 0));
        setTextById('prop-max-dist-direct', window.formatDist(data.my_max_distance_km || 0, 0));
        setTextById('prop-avg-dist', window.formatDist(data.avg_distance_km || 0, 0));
        setTextById('prop-is-1h', data.is_stations_1h || 0);

        // Draw distance distribution chart
        if (data.distances && data.distances.length > 0) {
            drawDistanceChart(data.distances);
        }
        renderWatchedPaths(data.watched_paths);
        window.pvMap?.updateWatchedPaths?.(data.watched_paths);
        window.pvMap?.setPropagationVisuals?.(data);
    }

    function renderPropagationEvent(event) {
        const card = document.getElementById('prop-event-card');
        if (!card || !event) return;
        const state = event.state || 'normal';
        card.className = `prop-event-card ${state}`;
        setTextById('prop-event-state', state.toUpperCase());
        setTextById('prop-event-score', Math.round(event.current_score || 0));
        setTextById('prop-event-peak', Math.round(event.peak_score || 0));
        setTextById('prop-event-samples', `${event.sample_count || 0} sample${event.sample_count === 1 ? '' : 's'}`);
        const bearing = event.strongest_bearing == null ? '' : ` · ${Math.round(event.strongest_bearing)}°`;
        setTextById('prop-event-scope', `${event.strongest_scope === 'direct' ? 'Direct' : 'Regional'}${bearing}`);
        setTextById('prop-event-updated', event.updated_at
            ? `Sampled ${new Date(event.updated_at * 1000).toLocaleTimeString()}`
            : 'Waiting for live RF samples');
        const timeline = document.getElementById('prop-event-timeline');
        if (!timeline) return;
        const transitions = event.transitions || [];
        timeline.innerHTML = transitions.length
            ? transitions.slice(-6).map(item => `<span class="${_escapeHTML(item.state || 'normal')}"><b>${_escapeHTML((item.state || 'normal').toUpperCase())}</b> ${Math.round(item.score || 0)} · ${new Date((item.timestamp || 0) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>`).join('')
            : '<span>No opening lifecycle is active.</span>';
    }

    // Watched-path scope buttons carry their index in a data attribute; one
    // listener, bound at load, serves every render of the panel.
    document.addEventListener('click', (e) => {
        const button = e.target.closest?.('.watched-path-scope[data-scope-index]');
        if (button) window.pvMap?.focusWatchScopeByIndex(Number(button.dataset.scopeIndex));
    });

    function renderWatchedPaths(watched) {
        const panel = document.getElementById('watched-paths-panel');
        if (!panel) return;
        const opportunities = watched?.opportunities || [];
        if (!opportunities.length) {
            panel.innerHTML = '<div class="analytics-empty">No watched paths configured.</div>';
            return;
        }
        panel.innerHTML = opportunities.map((item, index) => {
            const conf = item.confidence || 'none';
            const probeLine = item.probes?.length
                ? item.probes.slice(0, 3).map((p) => `${_escapeHTML(p.callsign || '?')} ${window.formatDist(p.distance_km || 0, 0)} ${Math.round(p.heading_diff || 0)} deg off`).join('<br>')
                : 'No matching RF probes';
            const freq = item.frequency_mhz ? `${Number(item.frequency_mhz).toFixed(3)} MHz` : '';
            const mode = [item.band, item.mode, freq].filter(Boolean).join(' / ');
            const geometry = (item.path_geometry || '').replace(/_/g, ' ');
            const profile = `${Math.round((item.my_tx_power_w || 0))} W, ${Number(item.my_antenna_gain_dbi || 0).toFixed(1)} dBi, EIRP ${Math.round(item.my_eirp_w || 0)} W`;
            const bonus = item.capability_bonus ? `, score adj ${item.capability_bonus > 0 ? '+' : ''}${item.capability_bonus}` : '';
            const radius = item.target_area_radius_km ? ` - target area ${window.formatDist(item.target_area_radius_km || 0, 0)}` : '';
            const awareness = [item.watch_weather_enabled ? 'weather' : '', item.watch_lightning_enabled ? `lightning ${item.watch_alert_radius_miles || 25} mi` : ''].filter(Boolean).join(' + ');
            return `
                <div class="watched-path-card watched-path-${_escapeHTML(conf)}">
                    <div class="watched-path-top">
                        <strong>${_escapeHTML(item.callsign || 'Target')}</strong>
                        <span>${_escapeHTML(conf.toUpperCase())} ${Math.round(item.score || 0)}</span>
                    </div>
                    <div class="watched-path-meta">${_escapeHTML(mode || 'any band')} - ${window.formatDist(item.target_distance_km || 0, 0)} - bearing ${Math.round(item.target_heading || 0)} deg</div>
                    <div class="watched-path-meta">${_escapeHTML(geometry || 'geometry unknown')} - horizon ${window.formatDist(item.radio_horizon_km || 0, 0)}${radius}</div>
                    <div class="watched-path-meta">${_escapeHTML(profile + bonus)}</div>
                    ${awareness ? `<div class="watched-path-meta">Remote alerts: ${_escapeHTML(awareness)}</div>` : ''}
                    <div class="watched-path-probes">${probeLine}</div>
                    <button type="button" class="btn btn-small watched-path-scope" data-scope-index="${index}">View local scope</button>
                </div>
            `;
        }).join('');
    }

    // ── Charts ─────────────────────────────────────────────────

    function getChartTheme() {
        const color = window.pvThemeColor || ((token, fallback) => fallback);
        return {
            grid: color('--border', '#30363d'),
            text: color('--text-primary', '#e6edf3'),
            secondary: color('--text-secondary', '#8b949e'),
            muted: color('--text-muted', '#6e7681'),
            accent: color('--user-accent', '#58a6ff'),
            accentFill: `rgba(${color('--user-accent-rgb', '88, 166, 255')}, 0.1)`,
            positive: color('--accent-green', '#3fb950'),
        };
    }

    function drawDistanceChart(distances) {
        const canvas = document.getElementById('distance-chart');
        if (!canvas) return;

        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        const padding = { top: 20, right: 15, bottom: 30, left: 45 };

        ctx.clearRect(0, 0, w, h);

        if (distances.length === 0) return;

        // Create histogram bins
        const maxDist = Math.max(...distances, 50);
        const binSize = Math.max(10, Math.ceil(maxDist / 15 / 10) * 10);
        const numBins = Math.ceil(maxDist / binSize) + 1;
        const bins = new Array(numBins).fill(0);

        distances.forEach(d => {
            const bin = Math.floor(d / binSize);
            if (bin < numBins) bins[bin]++;
        });

        const maxCount = Math.max(...bins, 1);
        const chartW = w - padding.left - padding.right;
        const chartH = h - padding.top - padding.bottom;
        const barW = chartW / numBins - 2;
        const theme = getChartTheme();

        // Draw axes
        ctx.strokeStyle = theme.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padding.left, padding.top);
        ctx.lineTo(padding.left, h - padding.bottom);
        ctx.lineTo(w - padding.right, h - padding.bottom);
        ctx.stroke();

        // Draw bars
        bins.forEach((count, i) => {
            if (count === 0) return;
            const x = padding.left + (i * (chartW / numBins)) + 1;
            const barH = (count / maxCount) * chartH;
            const y = h - padding.bottom - barH;

            // Gradient by distance
            const dist = (i + 0.5) * binSize;
            let color;
            if (dist > 200) color = '#bc8cff';
            else if (dist > 100) color = '#3fb950';
            else if (dist > 50) color = '#d29922';
            else color = '#f85149';

            ctx.fillStyle = color;
            ctx.fillRect(x, y, barW, barH);

            // Count label
            if (count > 0) {
                ctx.fillStyle = theme.text;
                ctx.font = '10px sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText(count, x + barW / 2, y - 4);
            }
        });

        // X-axis labels
        ctx.fillStyle = theme.secondary;
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        for (let i = 0; i <= numBins; i += Math.max(1, Math.floor(numBins / 6))) {
            const x = padding.left + (i * (chartW / numBins));
            const label = `${Math.round(window.convertDist(i * binSize))}`;
            ctx.fillText(label, x, h - padding.bottom + 14);
        }

        // Labels
        ctx.fillStyle = theme.muted;
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`Distance (${window.distLabel()})`, w / 2, h - 4);

        ctx.save();
        ctx.translate(12, h / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText('Stations', 0, 0);
        ctx.restore();
    }

    function drawPropHistoryChart(history) {
        const canvas = document.getElementById('prop-history-chart');
        if (!canvas || !history || history.length === 0) return;

        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        const padding = { top: 20, right: 15, bottom: 30, left: 45 };

        ctx.clearRect(0, 0, w, h);

        const chartW = w - padding.left - padding.right;
        const chartH = h - padding.top - padding.bottom;
        const theme = getChartTheme();

        const counts = history.map(p => p.rf_station_count || 0);
        const maxCount = Math.max(...counts, 1);
        const times = history.map(p => p.timestamp);
        const minTime = Math.min(...times);
        const maxTime = Math.max(...times);
        const timeRange = maxTime - minTime || 1;

        // Draw axes
        ctx.strokeStyle = theme.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padding.left, padding.top);
        ctx.lineTo(padding.left, h - padding.bottom);
        ctx.lineTo(w - padding.right, h - padding.bottom);
        ctx.stroke();

        // Draw line chart for station count
        ctx.beginPath();
        ctx.strokeStyle = theme.accent;
        ctx.lineWidth = 2;
        history.forEach((point, i) => {
            const x = padding.left + ((point.timestamp - minTime) / timeRange) * chartW;
            const y = h - padding.bottom - ((point.rf_station_count || 0) / maxCount) * chartH;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();

        // Fill area under curve
        ctx.lineTo(padding.left + chartW, h - padding.bottom);
        ctx.lineTo(padding.left, h - padding.bottom);
        ctx.closePath();
        ctx.fillStyle = theme.accentFill;
        ctx.fill();

        // Draw max distance on secondary axis
        const maxDists = history.map(p => p.max_distance_km || 0);
        const maxDistVal = Math.max(...maxDists, 1);

        ctx.beginPath();
        ctx.strokeStyle = theme.positive;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        history.forEach((point, i) => {
            const x = padding.left + ((point.timestamp - minTime) / timeRange) * chartW;
            const y = h - padding.bottom - ((point.max_distance_km || 0) / maxDistVal) * chartH;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);

        // X-axis time labels
        ctx.fillStyle = theme.secondary;
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        const numLabels = 6;
        for (let i = 0; i <= numLabels; i++) {
            const t = minTime + (timeRange * i / numLabels);
            const x = padding.left + (chartW * i / numLabels);
            const d = new Date(t * 1000);
            ctx.fillText(d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), x, h - padding.bottom + 14);
        }

        // Legend
        ctx.fillStyle = theme.accent;
        ctx.fillRect(padding.left + 10, padding.top + 2, 12, 3);
        ctx.fillStyle = theme.secondary;
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('Stations', padding.left + 26, padding.top + 7);

        ctx.fillStyle = theme.positive;
        ctx.fillRect(padding.left + 90, padding.top + 2, 12, 3);
        ctx.fillStyle = theme.secondary;
        ctx.fillText('Max Dist', padding.left + 106, padding.top + 7);
    }

    async function fetchPropagationHistory() {
        try {
            const resp = await fetch('/api/propagation/history?hours=24');
            const data = await resp.json();
            if (data.history) {
                drawPropHistoryChart(data.history);
            }
        } catch (e) {
            console.error('Failed to fetch propagation history:', e);
        }
    }

    // ── Uptime ─────────────────────────────────────────────────

    function syncServerUptime(status) {
        const elapsed = status.uptime_seconds;
        if (typeof elapsed !== 'number' || !Number.isFinite(elapsed) || elapsed < 0) return;
        uptimeStart = Date.now() / 1000 - elapsed;
        updateUptime();
    }

    function updateUptime() {
        if (!uptimeStart) return;
        const seconds = Math.max(0, Math.floor(Date.now() / 1000 - uptimeStart));
        const days = Math.floor(seconds / 86400);
        const h = Math.floor((seconds % 86400) / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = seconds % 60;
        const clock = [h, m, s].map(value => String(value).padStart(2, '0')).join(':');
        const str = days ? `${String(days).padStart(2, '0')}:${clock}` : clock;
        setTextById('footer-uptime', `Uptime: ${str}`);
    }

    // ── Helpers ────────────────────────────────────────────────

    function setTextById(id, text) {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    }

    function showSystemNotification(message, type = 'info') {
        const div = document.createElement('div');
        div.className = `alert-notification system-notification ${type}`;
        const icon = type === 'error' ? '⚠️' : '📡';
        div.innerHTML = `<span class="alert-notif-icon">${icon}</span> ${_escapeHTML(message || '')}`;
        document.body.appendChild(div);
        setTimeout(() => { div.classList.add('fade-out'); }, 3200);
        setTimeout(() => { div.remove(); }, 3800);
    }

    function showBandAlertNotification(alert) {
        // Create a floating notification banner
        const div = document.createElement('div');
        div.className = 'alert-notification';
        if (alert.type === 'watched_path') {
            div.innerHTML = `<span class="alert-notif-icon">!</span> <b>Watched VHF Path</b> ` +
                `${_escapeHTML(alert.callsign || '')} - ${window.formatDist(alert.target_distance_km || 0, 0)} ` +
                `bearing ${Math.round(alert.target_heading || 0)} deg - ${_escapeHTML((alert.confidence || 'unknown').toUpperCase())}`;
            document.body.appendChild(div);
            setTimeout(() => { div.classList.add('fade-out'); }, 12000);
            setTimeout(() => { div.remove(); }, 15000);
            return;
        }
        const title = alert.type === 'my_station_opening' ? 'My Station Band Opening!' : 'Regional Band Watch';
        div.innerHTML = `<span class="alert-notif-icon">🚨</span> <b>${_escapeHTML(title)}</b> ` +
            `RF: ${alert.rf_stations ?? 0} stations · Max: ${window.formatDist(alert.max_distance_km || 0, 0)} · ` +
            `${_escapeHTML((alert.level || 'unknown').toUpperCase())}`;
        const details = document.createElement('button');
        details.type = 'button';
        details.className = 'btn btn-sm';
        details.textContent = 'View opening';
        details.addEventListener('click', () => window.pvEvidence?.openAlert(alert));
        div.append(' ', details);
        document.body.appendChild(div);
        // Auto-dismiss after 15 seconds
        setTimeout(() => { div.classList.add('fade-out'); }, 12000);
        setTimeout(() => { div.remove(); }, 15000);
    }

    async function refreshLiveData() {
        if (liveSyncPending || document.hidden) return;
        window._lastFullSync = Date.now();
        liveSyncPending = true;
        try {
            const [statusResp, stationsResp] = await Promise.all([
                fetch('/api/status'),
                fetch(`/api/stations/all?hours=${window._expireMinutes > 0 ? window._expireMinutes / 60 : 0}`),
            ]);
            if (statusResp.ok) handleStatus(await statusResp.json());
            if (stationsResp.ok) {
                const data = await stationsResp.json();
                window.pvStations?.syncStations(data.rf || [], data.aprs_is || []);
            }
        } catch (e) {
            console.error('Failed to refresh live data:', e);
        } finally {
            liveSyncPending = false;
        }
    }

    // ── About info ──────────────────────────────────────────────

    async function loadAboutInfo() {
        try {
            const resp = await fetch('/api/version');
            const data = await resp.json();
            const v = data.version || '1.0.0';
            const el1 = document.getElementById('about-version');
            const el2 = document.getElementById('about-version-detail');
            if (el1) el1.textContent = 'v' + v;
            if (el2) el2.textContent = v;
        } catch (e) { /* keep static defaults */ }

        await loadUpdateStatus();
    }

    function initUpdateCheckerUi() {
        const btn = document.getElementById('btn-check-updates');
        if (btn) {
            btn.addEventListener('click', () => {
                loadUpdateStatus(true);
            });
        }
        document.getElementById('btn-install-update')?.addEventListener('click', installUpdate);

        document.getElementById('update-alert-close')?.addEventListener('click', () => {
            dismissUpdateBanner();
        });
    }

    let updateInstallPending = false;
    async function installUpdate() {
        if (updateInstallPending) return;
        updateInstallPending = true;
        const btn = document.getElementById('btn-install-update');
        const detail = document.getElementById('about-update-detail');
        const notice = document.createElement('div');
        notice.className = 'update-install-progress';
        notice.setAttribute('role', 'status');
        document.body.appendChild(notice);
        const report = (text, label) => {
            notice.textContent = text;
            if (detail) detail.textContent = text;
            if (btn) btn.textContent = label;
        };
        if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
        report('Checking the release and preparing your update...', 'Preparing...');
        let handoff = false, stopped = false, timer, originalInstance;
        const started = Date.now();
        const poll = async () => {
            try {
                const response = await fetch('/api/update-install-status', {
                    cache: 'no-store', signal: AbortSignal.timeout(5000),
                });
                if (response.ok) {
                    const status = await response.json();
                    if (!originalInstance) originalInstance = status.instance;
                    if (handoff && originalInstance && status.instance !== originalInstance) {
                        stopped = true;
                        report('Update complete. Refreshing this tab...', 'Refreshing...');
                        window.location.reload();
                        return;
                    }
                    if (!handoff && status.phase === 'downloading') {
                        const mb = (status.downloaded_bytes / 1048576).toFixed(1);
                        const progress = status.total_bytes > 0
                            ? `${Math.min(100, Math.round(status.downloaded_bytes * 100 / status.total_bytes))}% (${mb} MB)`
                            : `${mb} MB received`;
                        report(`Downloading update: ${progress}. Please keep this tab open.`, 'Downloading...');
                    }
                }
            } catch (_) { /* Backend is expected to be unavailable during setup. */ }
            if (!stopped && Date.now() - started < 20 * 60 * 1000) {
                timer = setTimeout(poll, 2000);
            } else if (!stopped) {
                report('Still waiting for APRS PropView. Finish setup with Launch APRS PropView selected. If needed, launch the desktop shortcut and refresh this tab.', 'Waiting for app...');
            }
        };
        await poll();
        try {
            const resp = await fetch('/api/update-install', { method: 'POST' });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.success) throw new Error(data.message || `Update failed with HTTP ${resp.status}`);
            originalInstance = originalInstance || data.instance;
            handoff = true;
            report('Download complete. Closing APRS PropView and opening setup; this can take a minute or more on slower PCs. Complete setup with Launch APRS PropView selected. This tab will refresh when the app is ready.', 'Waiting for setup...');
        } catch (e) {
            stopped = true;
            clearTimeout(timer);
            updateInstallPending = false;
            report(`Could not complete the update request: ${e.message}. If setup has opened, finish it and refresh this tab; otherwise retry.`, 'Retry update');
            if (btn) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
        }
    }

    window.addEventListener('pvthemechange', fetchPropagationHistory);

    function dismissUpdateBanner() {
        const banner = document.getElementById('update-alert-banner');
        const latestVersion = banner?.dataset.latestVersion;
        if (latestVersion) {
            localStorage.setItem(`${UPDATE_BANNER_DISMISS_KEY}:${latestVersion}`, '1');
        }
        if (banner) {
            banner.style.display = 'none';
        }
    }

    function syncUpdateBanner(data) {
        const banner = document.getElementById('update-alert-banner');
        const textEl = document.getElementById('update-alert-text');
        const linkEl = document.getElementById('update-alert-link');
        if (!banner || !textEl || !linkEl) return;

        if (!data?.update_available) {
            banner.style.display = 'none';
            banner.dataset.latestVersion = '';
            return;
        }

        const latestVersion = data.latest_version || '';
        if (latestVersion && localStorage.getItem(`${UPDATE_BANNER_DISMISS_KEY}:${latestVersion}`) === '1') {
            banner.style.display = 'none';
            banner.dataset.latestVersion = latestVersion;
            return;
        }

        banner.dataset.latestVersion = latestVersion;
        textEl.textContent = `A newer APRS PropView release is available: v${latestVersion}.`;
        linkEl.href = 'https://github.com/RF-YVY/APRS-PropView/releases';
        banner.style.display = 'flex';
    }

    async function loadUpdateStatus(force) {
        await window.pvOperator.ready;
        if (!window.pvOperator.authenticated) return;
        if (updateCheckPending) return;
        updateCheckPending = true;

        const messageEl = document.getElementById('about-update-message');
        const detailEl = document.getElementById('about-update-detail');
        const linkEl = document.getElementById('about-update-link');
        const footerEl = document.getElementById('footer-update');
        const buttonEl = document.getElementById('btn-check-updates');
        const installButtonEl = document.getElementById('btn-install-update');

        if (buttonEl) buttonEl.disabled = true;
        if (installButtonEl && force && !updateInstallPending) installButtonEl.style.display = 'none';
        if (messageEl && force) messageEl.textContent = 'Checking GitHub releases...';
        if (detailEl && force) detailEl.textContent = '';

        try {
            const url = force ? '/api/update-status?force=true' : '/api/update-status';
            const resp = await fetch(url);
            if (!resp.ok) {
                throw new Error(`Update check failed with HTTP ${resp.status}`);
            }
            const data = await resp.json();
            renderUpdateStatus(data, { messageEl, detailEl, linkEl, footerEl });
        } catch (e) {
            console.error('Failed to check for updates:', e);
            if (messageEl) messageEl.textContent = 'Could not check for updates right now.';
            if (detailEl) detailEl.textContent = 'Open the GitHub releases page to verify manually.';
            if (footerEl) footerEl.style.display = 'none';
            syncUpdateBanner(null);
        } finally {
            if (buttonEl) buttonEl.disabled = false;
            updateCheckPending = false;
        }
    }

    function renderUpdateStatus(data, els) {
        const { messageEl, detailEl, linkEl, footerEl } = els;
        const currentVersion = data?.current_version || '1.5.7.0';
        const latestVersion = data?.latest_version || currentVersion;
        const releaseUrl = 'https://github.com/RF-YVY/APRS-PropView/releases';
        const publishedAt = data?.published_at ? formatReleaseDate(data.published_at) : '';
        const installButtonEl = document.getElementById('btn-install-update');

        if (linkEl) linkEl.href = releaseUrl;
        syncUpdateBanner(data);
        if (installButtonEl && !updateInstallPending) {
            const canInstallUpdate = data?.update_available && data?.installer_url && data?.installer_install_supported;
            installButtonEl.style.display = canInstallUpdate ? 'inline-flex' : 'none';
            installButtonEl.title = data?.installer_name
                ? `Download and run ${data.installer_name}`
                : 'Download and run the setup installer';
        }

        if (updateInstallPending) return;
        if (data?.update_available) {
            if (messageEl) messageEl.textContent = `Update available: v${latestVersion}`;
            if (detailEl) {
                detailEl.textContent = publishedAt
                    ? `You are running v${currentVersion}. GitHub shows v${latestVersion}, published ${publishedAt}.`
                    : `You are running v${currentVersion}. GitHub shows v${latestVersion}.`;
            }
            if (footerEl) {
                footerEl.style.display = 'inline-flex';
                footerEl.textContent = `Update available: v${latestVersion}`;
                footerEl.classList.add('is-available');
            }
            return;
        }

        if (data?.current_is_newer_than_release) {
            if (messageEl) messageEl.textContent = 'You are on the newest version.';
            if (detailEl) {
                detailEl.textContent = publishedAt
                    ? `You are running v${currentVersion}. The newest published release is v${latestVersion}, from ${publishedAt}.`
                    : `You are running v${currentVersion}. The newest published release is v${latestVersion}.`;
            }
            if (footerEl) {
                footerEl.style.display = 'none';
                footerEl.textContent = '';
                footerEl.classList.remove('is-available');
            }
            return;
        }

        if (messageEl) {
            messageEl.textContent = data?.error
                ? 'Could not check for updates right now.'
                : 'You are on the newest version.';
        }
        if (detailEl) {
            if (data?.error) {
                detailEl.textContent = data.message || 'Open the GitHub releases page to verify manually.';
            } else if (publishedAt) {
                detailEl.textContent = `Latest release checked: v${latestVersion}, published ${publishedAt}.`;
            } else {
                detailEl.textContent = `Latest release checked: v${latestVersion}.`;
            }
        }
        if (footerEl) {
            footerEl.style.display = 'none';
            footerEl.textContent = '';
            footerEl.classList.remove('is-available');
        }
    }

    function formatReleaseDate(value) {
        try {
            return new Date(value).toLocaleDateString([], {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
            });
        } catch {
            return value;
        }
    }

    // ── Font management ──────────────────────────────────────────

    function applyFont(fontFamily) {
        if (fontFamily) {
            document.documentElement.style.setProperty('--font-family', fontFamily);
        } else {
            document.documentElement.style.removeProperty('--font-family');
        }
    }

    function initGpsControls() {
        document.getElementById('cfg-gps-source')?.addEventListener('change', updateGpsSourceVisibility);
        document.getElementById('btn-gps-browser')?.addEventListener('click', toggleBrowserGps);
        updateGpsSourceVisibility();
    }

    function updateGpsSourceVisibility() {
        const source = getVal('cfg-gps-source') || 'browser';
        document.querySelectorAll('.gps-source-setting').forEach(row => {
            row.classList.toggle('visible', row.classList.contains(`gps-source-${source}`));
        });
        const browserCapable = source === 'browser' || source === 'any';
        const btn = document.getElementById('btn-gps-browser');
        if (btn) {
            btn.disabled = !browserCapable;
            btn.title = getGpsBrowserButtonTitle(source, browserCapable);
            if (!browserCapable) btn.textContent = getGpsSourceButtonText(source);
            else if (gpsWatchId === null) btn.textContent = getGpsBrowserStartText(source);
            else btn.textContent = getGpsBrowserStopText(source);
        }
        if (!browserCapable && gpsWatchId !== null) {
            navigator.geolocation.clearWatch(gpsWatchId);
            gpsWatchId = null;
            const textEl = document.getElementById('gps-status-text');
            if (textEl) textEl.textContent = 'Browser GPS stopped; selected source is waiting for its own input.';
        }
    }

    function getGpsBrowserStartText(source) {
        return source === 'any' ? 'Start Browser GPS' : 'Start GPS';
    }

    function getGpsBrowserStopText(source) {
        return source === 'any' ? 'Stop Browser GPS' : 'Stop GPS';
    }

    function getGpsSourceButtonText(source) {
        const labels = {
            self_packet: 'Using APRS packets',
            nmea_serial: 'Using NMEA serial',
            nmea_tcp: 'Using NMEA TCP',
            nmea_udp: 'Using NMEA UDP',
            gpsd: 'Using gpsd',
        };
        return labels[source] || 'Browser GPS unavailable';
    }

    function getGpsBrowserButtonTitle(source, browserCapable) {
        if (browserCapable) return 'Start or stop this browser/device location sharing';
        const titles = {
            self_packet: 'This source uses your own APRS position packets.',
            nmea_serial: 'This source reads from the configured NMEA serial GPS port.',
            nmea_tcp: 'This source reads from the configured NMEA TCP stream.',
            nmea_udp: 'This source listens for NMEA UDP sentences on the configured port.',
            gpsd: 'This source connects to the configured gpsd daemon.',
        };
        return titles[source] || 'Select Browser or Any Source to use browser/device location.';
    }

    function initSettingsDirtyTracking() {
        const panel = document.querySelector('.settings-panel');
        if (!panel) return;

        panel.addEventListener('input', (e) => {
            if (isSettingsControl(e.target)) markSettingsDirty(null, e.target);
        });
        panel.addEventListener('change', (e) => {
            if (isSettingsControl(e.target)) markSettingsDirty(null, e.target);
        });
    }

    function initMapSearch() {
        const wrap = document.getElementById('map-search-wrap');
        const input = document.getElementById('map-search-call');
        const button = document.getElementById('btn-map-search');
        const collapse = document.getElementById('btn-map-search-collapse');
        const expand = () => {
            wrap?.classList.remove('collapsed');
            setTimeout(() => input?.focus(), 0);
        };
        const collapseSearch = () => {
            wrap?.classList.add('collapsed');
            if (input) input.value = '';
        };
        const run = () => {
            if (wrap?.classList.contains('collapsed')) {
                expand();
                return;
            }
            const result = window.pvMap?.searchStation(input?.value || '');
            if (!result?.found) {
                showSystemNotification(result?.message || 'Station not found on map.', 'error');
                return;
            }
            showSystemNotification(`Centered on ${result.callsign}.`, 'info');
        };
        button?.addEventListener('click', run);
        collapse?.addEventListener('click', collapseSearch);
        input?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                run();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                collapseSearch();
            }
        });
        input?.addEventListener('input', (e) => {
            const start = e.target.selectionStart;
            const end = e.target.selectionEnd;
            e.target.value = e.target.value.toUpperCase();
            e.target.setSelectionRange(start, end);
        });
    }

    function initSettingsDescriptions() {
        const descriptions = {
            'cfg-web-host': 'Network address the web UI binds to. 127.0.0.1 is local-only; 0.0.0.0 allows LAN access.',
            'cfg-web-port': 'TCP port for the web UI. Changing it requires using the new port in your browser.',
            'cfg-unit-system': 'Switches distance, weather temperature, wind, and precipitation displays between Imperial and Metric units.',
            'cfg-wx-wxnow-conditions': 'When WXnow supplies station measurements, Open-Meteo is queried only for general condition text and icon.',
            'cfg-status-source': 'Chooses what the periodic status beacon says: propagation, preset text, or direct-heard stations.',
            'cfg-status-dynamic-order': 'Chooses whether preset messages rotate in order or are selected randomly.',
            'cfg-status-dynamic-messages': 'One APRS status message per line. Each line is trimmed to the configured max length.',
            'cfg-status-weather-alerts': 'When enabled, active severe weather alerts can also be sent as APRS status beacons.',
            'cfg-status-weather-cooldown': 'Minimum time between weather-alert beacons for the same station.',
            'cfg-msg-retention': 'How long APRS message history is kept in the local database.',
        };

        document.querySelectorAll('.settings-section .settings-row').forEach((row) => {
            if (row.querySelector('.setting-description')) return;
            const label = row.querySelector('label');
            if (!label) return;
            const targetId = label.getAttribute('for') || row.querySelector('[id^="cfg-"]')?.id || '';
            const labelText = (label.textContent || '').trim();
            if (!labelText) return;
            const text = descriptions[targetId];
            if (!text) return;
            const desc = document.createElement('div');
            desc.className = 'setting-description';
            desc.textContent = text;
            row.appendChild(desc);
        });
    }

    function isSettingsControl(el) {
        return !!(
            el &&
            el.id &&
            el.id.startsWith('cfg-') &&
            !el.hasAttribute('data-local-setting') &&
            el.id !== 'cfg-is-filter'
        );
    }

    function getSettingsSectionForControl(el) {
        return el?.closest?.('.settings-section') || null;
    }

    function markSettingsSectionDirty(el) {
        const section = getSettingsSectionForControl(el);
        if (!section) return;
        section.classList.add('settings-section-dirty');
        const category = section.dataset.settingsCategory;
        if (category) {
            const safeCategory = window.CSS?.escape ? CSS.escape(category) : category.replace(/"/g, '\\"');
            document
                .querySelector(`.settings-quicknav-btn[data-settings-category="${safeCategory}"]`)
                ?.classList.add('settings-section-dirty');
        }
        updateSettingsDirtySummary();
    }

    function updateSettingsDirtySummary() {
        const dirtySections = Array.from(document.querySelectorAll('.settings-section.settings-section-dirty'));
        const count = dirtySections.length;
        const badge = document.getElementById('settings-unsaved-count');
        if (badge) {
            badge.hidden = count === 0;
            badge.textContent = count ? String(count) : '';
            badge.title = `${count} modified ${count === 1 ? 'section' : 'sections'}`;
        }
        const freshness = document.getElementById('settings-action-freshness');
        if (freshness) {
            freshness.textContent = count
                ? `${count} modified ${count === 1 ? 'section' : 'sections'} not saved`
                : 'Configuration up to date';
        }
        window.pvRefreshSettingsContext?.();
    }

    function setUnsavedSettingsReminder(visible, message) {
        let reminder = document.getElementById('settings-unsaved-reminder');
        if (!reminder && visible) {
            reminder = document.createElement('div');
            reminder.id = 'settings-unsaved-reminder';
            reminder.className = 'settings-unsaved-reminder';
            reminder.innerHTML = `
                <span id="settings-unsaved-reminder-text">Unsaved settings</span>
                <button type="button" id="settings-unsaved-save">Save</button>
            `;
            document.body.appendChild(reminder);
            document.getElementById('settings-unsaved-save')?.addEventListener('click', saveSettings);
        }
        if (!reminder) return;
        const text = document.getElementById('settings-unsaved-reminder-text');
        if (text) text.textContent = message || 'Unsaved settings. Save Configuration to keep these changes.';
        reminder.classList.toggle('visible', !!visible);
    }

    function showSettingsSavedPopup(message = 'Settings Saved') {
        let popup = document.getElementById('settings-saved-popup');
        if (!popup) {
            popup = document.createElement('div');
            popup.id = 'settings-saved-popup';
            popup.className = 'settings-saved-popup';
            document.body.appendChild(popup);
        }
        popup.textContent = message;
        popup.classList.remove('visible');
        void popup.offsetWidth;
        popup.classList.add('visible');
        clearTimeout(showSettingsSavedPopup._timer);
        showSettingsSavedPopup._timer = setTimeout(() => {
            popup.classList.remove('visible');
        }, 3000);
    }

    function markSettingsDirty(message, sourceEl) {
        if (settingsLoading) return;
        settingsDirty = true;
        markSettingsSectionDirty(sourceEl || document.activeElement);
        const statusEl = document.getElementById('settings-status');
        document.querySelectorAll('.btn-save-settings').forEach((btn) => btn.classList.add('dirty'));
        if (statusEl) {
            statusEl.style.display = 'block';
            statusEl.className = 'settings-status warning dirty';
            statusEl.textContent = message || 'Unsaved settings. Save Configuration to apply these changes and keep them after restart.';
        }
        setUnsavedSettingsReminder(true, message);
        updateFirstRunChecklist();
    }
    window.pvMarkSettingsDirty = markSettingsDirty;

    function escapeHtml(text) {
        return String(text ?? '').replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;',
        }[ch]));
    }

    function updateFirstRunChecklist() {
        const list = document.getElementById('first-run-checklist');
        if (!list) return;
        const call = (getVal('cfg-callsign') || '').trim().toUpperCase();
        const lat = parseFloat(getVal('cfg-latitude'));
        const lon = parseFloat(getVal('cfg-longitude'));
        const pass = (getVal('cfg-is-passcode') || '').trim();
        const passcodeConfigured = (!!pass && pass !== '-1' && !pass.includes('*')) ||
            (!!aprsIsPasscodeConfigured && pass.includes('*'));
        const aprsFilter = buildFilterString();
        const ports = collectRfPorts();
        const aprsEnabled = !!document.getElementById('cfg-is-enabled')?.checked;
        const items = [
            ['station', !!call && !['N0CALL', 'NOCALL', 'MYCALL', 'TEST'].includes(call), 'Set your callsign'],
            ['station', Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0), 'Set the station location'],
            ['radio', ports.some((port) => port.enabled) || aprsEnabled, 'Enable at least one receive source'],
            ['radio', !aprsEnabled || !!aprsFilter, 'Set an APRS-IS range filter'],
            ['radio', !aprsEnabled || passcodeConfigured, 'Set the APRS-IS passcode when transmitting'],
            ['overview', !settingsDirty, 'Save the current settings'],
        ];
        list.innerHTML = items.map(([category, done, label]) => (
            `<button type="button" class="first-run-item ${done ? 'done' : ''}" data-settings-jump="${category}">
                <span class="first-run-state" aria-hidden="true">${done ? '✓' : '→'}</span>
                <span>${escapeHtml(label)}</span>
            </button>`
        )).join('');
    }
    window.pvUpdateFirstRunChecklist = updateFirstRunChecklist;

    function defaultRfPort(type) {
        const normalized = type === 'tcp' ? 'tcp' : 'serial';
        if (normalized === 'tcp') {
            return {
                name: 'KISS TCP 127.0.0.1:8001',
                enabled: true,
                type: 'tcp',
                host: '127.0.0.1',
                tcp_port: 8001,
                protocol: 'kiss',
                mode: 'kiss',
                rx_only_rf: false,
                rx_only_is: false,
            };
        }
        return {
            name: 'KISS Serial COM3',
            enabled: true,
            type: 'serial',
            port: 'COM3',
            baudrate: 9600,
            mode: 'kiss',
            flow_control: 'none',
            init_profile: 'none',
            init_commands: '',
            rx_only_rf: false,
            rx_only_is: false,
        };
    }

    function rfPortsFromConfig(cfg) {
        if (Array.isArray(cfg?.rf_ports) && cfg.rf_ports.length) {
            return cfg.rf_ports.map((port) => ({ ...defaultRfPort(port.type), ...port }));
        }

        const ports = [];
        if (cfg?.kiss_serial?.enabled) {
            ports.push({
                ...defaultRfPort('serial'),
                name: `KISS Serial ${cfg.kiss_serial.port || 'COM3'}`,
                port: cfg.kiss_serial.port || 'COM3',
                baudrate: cfg.kiss_serial.baudrate || 9600,
                mode: cfg.kiss_serial.mode || 'kiss',
                flow_control: cfg.kiss_serial.flow_control || 'none',
                init_profile: cfg.kiss_serial.init_profile || 'none',
                init_commands: cfg.kiss_serial.init_commands || '',
            });
        }
        if (cfg?.kiss_tcp?.enabled) {
            ports.push({
                ...defaultRfPort('tcp'),
                name: `KISS TCP ${cfg.kiss_tcp.host || '127.0.0.1'}:${cfg.kiss_tcp.port || 8001}`,
                host: cfg.kiss_tcp.host || '127.0.0.1',
                tcp_port: cfg.kiss_tcp.port || 8001,
            });
        }
        return ports;
    }

    function initRfPortsControls() {
        const list = document.getElementById('cfg-rf-ports-list');
        list?.addEventListener('input', (e) => {
            if (e.target?.classList?.contains('rf-port-field')) markSettingsDirty();
        });
        list?.addEventListener('change', (e) => {
            if (e.target?.classList?.contains('rf-port-field')) markSettingsDirty();
        });
        document.getElementById('btn-rf-port-add-serial')?.addEventListener('click', () => {
            const ports = collectRfPorts();
            ports.push(defaultRfPort('serial'));
            renderRfPorts(ports);
            markSettingsDirty();
        });
        document.getElementById('btn-rf-port-add-tcp')?.addEventListener('click', () => {
            const ports = collectRfPorts();
            ports.push(defaultRfPort('tcp'));
            renderRfPorts(ports);
            markSettingsDirty();
        });
    }

    function renderRfPorts(ports) {
        const list = document.getElementById('cfg-rf-ports-list');
        if (!list) return;
        const items = Array.isArray(ports) ? ports : [];
        if (!items.length) {
            list.innerHTML = '<div class="rf-ports-empty">No RF ports configured.</div>';
            return;
        }

        list.innerHTML = items.map((rawPort, index) => {
            const port = { ...defaultRfPort(rawPort.type), ...rawPort };
            const type = port.type === 'tcp' ? 'tcp' : 'serial';
            const name = port.name || (type === 'tcp' ? `KISS TCP ${port.host}:${port.tcp_port}` : `KISS Serial ${port.port}`);
            return `
                <div class="rf-port-card" data-rf-port-index="${index}">
                    <div class="rf-port-card-header">
                        <label class="rf-port-enabled">
                            <input type="checkbox" class="rf-port-field" data-field="enabled" ${port.enabled ? 'checked' : ''}>
                            <span>${_escapeHTML(name)}</span>
                        </label>
                        <button type="button" class="settings-toolbar-btn rf-port-remove">Remove</button>
                    </div>
                    <div class="rf-port-fields">
                        <div class="settings-row">
                            <label>Name</label>
                            <input type="text" class="rf-port-field" data-field="name" value="${_escapeHTML(name)}" maxlength="40">
                        </div>
                        <div class="settings-row">
                            <label>Type</label>
                            <select class="rf-port-field" data-field="type">
                                <option value="serial" ${type === 'serial' ? 'selected' : ''}>${RF_PORT_TYPES.serial}</option>
                                <option value="tcp" ${type === 'tcp' ? 'selected' : ''}>${RF_PORT_TYPES.tcp}</option>
                            </select>
                        </div>
                        <div class="settings-row rf-port-check-row">
                            <label>Receive Only</label>
                            <div class="rf-port-checkboxes">
                                <label><input type="checkbox" class="rf-port-field" data-field="rx_only_rf" ${port.rx_only_rf ? 'checked' : ''}> RF TX off</label>
                                <label><input type="checkbox" class="rf-port-field" data-field="rx_only_is" ${port.rx_only_is ? 'checked' : ''}> IS gated TX off</label>
                            </div>
                        </div>
                        ${type === 'tcp' ? rfPortTcpFields(port) : rfPortSerialFields(port)}
                    </div>
                </div>
            `;
        }).join('');

        list.querySelectorAll('.rf-port-remove').forEach((btn) => {
            btn.addEventListener('click', () => {
                const card = btn.closest('.rf-port-card');
                const index = parseInt(card?.dataset.rfPortIndex || '-1', 10);
                const ports = collectRfPorts();
                ports.splice(index, 1);
                renderRfPorts(ports);
                markSettingsDirty();
            });
        });
        list.querySelectorAll('[data-field="type"]').forEach((select) => {
            select.addEventListener('change', () => {
                const ports = collectRfPorts();
                renderRfPorts(ports.map((port) => ({ ...defaultRfPort(port.type), ...port })));
                markSettingsDirty();
            });
        });
    }

    function rfPortSerialFields(port) {
        return `
            <div class="settings-row">
                <label>Serial Port</label>
                <input type="text" class="rf-port-field" data-field="port" value="${_escapeHTML(port.port || 'COM3')}">
            </div>
            <div class="settings-row">
                <label>Baudrate</label>
                <input type="number" class="rf-port-field" data-field="baudrate" value="${parseInt(port.baudrate, 10) || 9600}" min="300" max="921600">
            </div>
            <div class="settings-row">
                <label>Mode</label>
                <select class="rf-port-field" data-field="mode">
                    <option value="kiss" ${(port.mode || 'kiss') === 'kiss' ? 'selected' : ''}>KISS frames</option>
                    <option value="tnc2_monitor" ${port.mode === 'tnc2_monitor' ? 'selected' : ''}>TNC2 monitor text</option>
                </select>
            </div>
            <div class="settings-row">
                <label>Flow control</label>
                <select class="rf-port-field" data-field="flow_control">
                    <option value="none" ${(port.flow_control || 'none') === 'none' ? 'selected' : ''}>None</option>
                    <option value="xonxoff" ${port.flow_control === 'xonxoff' ? 'selected' : ''}>Xon/Xoff</option>
                    <option value="rtscts" ${port.flow_control === 'rtscts' ? 'selected' : ''}>RTS/CTS</option>
                    <option value="dsrdtr" ${port.flow_control === 'dsrdtr' ? 'selected' : ''}>DSR/DTR</option>
                </select>
            </div>
            <div class="settings-row">
                <label>Radio/TNC profile</label>
                <select class="rf-port-field" data-field="init_profile">
                    <option value="none" ${(port.init_profile || 'none') === 'none' ? 'selected' : ''}>Generic / already configured</option>
                    <option value="kenwood_thd7" ${port.init_profile === 'kenwood_thd7' ? 'selected' : ''}>Kenwood TH-D7 / TH-D7E</option>
                    <option value="kenwood_tmd700" ${port.init_profile === 'kenwood_tmd700' ? 'selected' : ''}>Kenwood TM-D700</option>
                    <option value="kenwood_thd72" ${port.init_profile === 'kenwood_thd72' ? 'selected' : ''}>Kenwood TH-D72</option>
                    <option value="generic_tnc2_kiss" ${port.init_profile === 'generic_tnc2_kiss' ? 'selected' : ''}>Generic TNC2 KISS startup</option>
                </select>
            </div>
            <div class="settings-row settings-row-stacked rf-port-init-row">
                <label>Extra init commands</label>
                <textarea class="rf-port-field" data-field="init_commands" rows="3">${_escapeHTML(port.init_commands || '')}</textarea>
            </div>
        `;
    }

    function rfPortTcpFields(port) {
        return `
            <div class="settings-row">
                <label>Host</label>
                <input type="text" class="rf-port-field" data-field="host" value="${_escapeHTML(port.host || '127.0.0.1')}">
            </div>
            <div class="settings-row">
                <label>TCP Port</label>
                <input type="number" class="rf-port-field" data-field="tcp_port" value="${parseInt(port.tcp_port, 10) || 8001}" min="1" max="65535">
            </div>
            <div class="settings-row">
                <label>Protocol</label>
                <select class="rf-port-field" data-field="protocol">
                    <option value="kiss" ${(port.protocol || 'kiss') === 'kiss' ? 'selected' : ''}>KISS server port</option>
                    <option value="agwpe" ${port.protocol === 'agwpe' ? 'selected' : ''}>AGWPE server port</option>
                </select>
            </div>
        `;
    }

    function collectRfPorts() {
        return Array.from(document.querySelectorAll('#cfg-rf-ports-list .rf-port-card')).map((card) => {
            const field = (name) => card.querySelector(`.rf-port-field[data-field="${name}"]`);
            const type = field('type')?.value === 'tcp' ? 'tcp' : 'serial';
            const enabled = !!field('enabled')?.checked;
            const name = (field('name')?.value || '').trim();
            if (type === 'tcp') {
                return {
                    name,
                    enabled,
                    type,
                    host: (field('host')?.value || '127.0.0.1').trim(),
                    tcp_port: parseInt(field('tcp_port')?.value, 10) || 8001,
                    protocol: field('protocol')?.value || 'kiss',
                    rx_only_rf: !!field('rx_only_rf')?.checked,
                    rx_only_is: !!field('rx_only_is')?.checked,
                };
            }
            return {
                name,
                enabled,
                type,
                port: (field('port')?.value || 'COM3').trim(),
                baudrate: parseInt(field('baudrate')?.value, 10) || 9600,
                mode: field('mode')?.value || 'kiss',
                flow_control: field('flow_control')?.value || 'none',
                init_profile: field('init_profile')?.value || 'none',
                init_commands: field('init_commands')?.value || '',
                rx_only_rf: !!field('rx_only_rf')?.checked,
                rx_only_is: !!field('rx_only_is')?.checked,
            };
        });
    }

    function clearSettingsDirty() {
        settingsDirty = false;
        document.querySelectorAll('.btn-save-settings').forEach((btn) => btn.classList.remove('dirty'));
        document
            .querySelectorAll('.settings-section-dirty')
            .forEach((el) => el.classList.remove('settings-section-dirty'));
        updateSettingsDirtySummary();
        setUnsavedSettingsReminder(false);
    }

    function toggleBrowserGps() {
        if (gpsWatchId !== null) {
            navigator.geolocation.clearWatch(gpsWatchId);
            gpsWatchId = null;
            const btn = document.getElementById('btn-gps-browser');
            if (btn) btn.textContent = getGpsBrowserStartText(getVal('cfg-gps-source') || 'browser');
            const textEl = document.getElementById('gps-status-text');
            if (textEl) textEl.textContent = 'Browser GPS stopped';
            return;
        }

        if (!navigator.geolocation) {
            showSystemNotification('This browser does not support geolocation.', 'error');
            return;
        }

        gpsWatchId = navigator.geolocation.watchPosition(
            async (position) => {
                const now = Date.now();
                if (now - lastGpsPost < 5000) return;
                lastGpsPost = now;
                try {
                    const resp = await fetch('/api/gps/location', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            source: 'browser',
                            latitude: position.coords.latitude,
                            longitude: position.coords.longitude,
                            accuracy_m: position.coords.accuracy,
                            map_update_enabled: getChk('cfg-gps-map-update'),
                            update_station_position: getVal('cfg-gps-update-station') === 'true',
                            station_position_locked: getChk('cfg-gps-position-locked'),
                        }),
                    });
                    const result = await resp.json();
                    if (!resp.ok || !result.success) {
                        throw new Error(result.message || 'GPS update rejected.');
                    }
                    handleGpsStatus(result.gps);
                } catch (e) {
                    const textEl = document.getElementById('gps-status-text');
                    if (textEl) textEl.textContent = e.message || 'GPS update failed';
                }
            },
            (error) => {
                const textEl = document.getElementById('gps-status-text');
                if (textEl) textEl.textContent = error.message || 'GPS permission denied';
                showSystemNotification(error.message || 'GPS permission denied.', 'error');
            },
            { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
        );

        const btn = document.getElementById('btn-gps-browser');
        if (btn) btn.textContent = getGpsBrowserStopText(getVal('cfg-gps-source') || 'browser');
    }

    // Apply saved font on initial load
    (async function initFont() {
        try {
            const cfg = await loadConfig(false);
            applyFont(cfg.web?.font_family || '');
            window._ghostMinutes = cfg.web?.ghost_after_minutes ?? 60;
            window._expireMinutes = cfg.web?.expire_after_minutes ?? 0;
        } catch (e) { /* use default */ }
    })();

    // ── Settings load/save ─────────────────────────────────────

    async function loadSettings() {
        settingsLoading = true;
        try {
            const cfg = await loadConfig(true);

            // Station
            setVal('cfg-callsign', cfg.station?.callsign);
            setVal('cfg-ssid', cfg.station?.ssid);
            setVal('cfg-latitude', cfg.station?.latitude);
            setVal('cfg-longitude', cfg.station?.longitude);
            updateDxViewLink(cfg);
            setVal('cfg-symbol-table', cfg.station?.symbol_table);
            setVal('cfg-symbol-code', cfg.station?.symbol_code);
            setVal('cfg-phg', cfg.station?.phg || '');
            setVal('cfg-equipment', cfg.station?.equipment || '');
            setVal('cfg-comment', cfg.station?.comment);
            setVal('cfg-beacon-interval', Math.round((cfg.station?.beacon_interval || 0) / 60));
            setVal('cfg-beacon-path', cfg.station?.beacon_path || 'WIDE1-1');

            // GPS
            setChk('cfg-gps-enabled', cfg.gps?.enabled);
            setVal('cfg-gps-source', cfg.gps?.source || 'browser');
            setVal('cfg-gps-update-station', String(!!cfg.gps?.update_station_position));
            setChk('cfg-gps-map-update', cfg.gps?.map_update_enabled ?? true);
            setChk('cfg-gps-position-locked', cfg.gps?.station_position_locked ?? true);
            setVal('cfg-gps-serial-port', cfg.gps?.serial_port || 'COM4');
            setVal('cfg-gps-serial-baud', cfg.gps?.serial_baudrate || 9600);
            setVal('cfg-gps-tcp-host', cfg.gps?.tcp_host || '127.0.0.1');
            setVal('cfg-gps-tcp-port', cfg.gps?.tcp_port || 10110);
            setVal('cfg-gps-udp-host', cfg.gps?.udp_host || '0.0.0.0');
            setVal('cfg-gps-udp-port', cfg.gps?.udp_port || 10110);
            setVal('cfg-gps-gpsd-host', cfg.gps?.gpsd_host || '127.0.0.1');
            setVal('cfg-gps-gpsd-port', cfg.gps?.gpsd_port || 2947);
            updateGpsSourceVisibility();

            // Digipeater
            setChk('cfg-digi-enabled', cfg.digipeater?.enabled);
            setVal('cfg-digi-aliases', (cfg.digipeater?.aliases || []).join(', '));
            setVal('cfg-digi-dedupe', parseFloat(((cfg.digipeater?.dedupe_interval || 0) / 60).toFixed(1)));

            // IGate
            setChk('cfg-igate-enabled', cfg.igate?.enabled);
            setChk('cfg-igate-rf2is', cfg.igate?.rf_to_is);
            setChk('cfg-igate-is2rf', cfg.igate?.is_to_rf);

            // APRS-IS
            setChk('cfg-is-enabled', cfg.aprs_is?.enabled);
            setVal('cfg-is-server', cfg.aprs_is?.server);
            setVal('cfg-is-port', cfg.aprs_is?.port);
            setVal('cfg-is-passcode', cfg.aprs_is?.passcode);
            aprsIsPasscodeConfigured = !!cfg.aprs_is?.passcode_configured;
            parseFilterIntoFields(cfg.aprs_is?.filter || '');

            renderRfPorts(rfPortsFromConfig(cfg));

            // Web
            setVal('cfg-web-host', cfg.web?.host);
            setVal('cfg-web-port', cfg.web?.port);
            await loadBrowserOptions();
            setVal('cfg-web-font', cfg.web?.font_family || '');
            applyUITheme(getUITheme());
            applyFont(cfg.web?.font_family || '');
            setVal('cfg-unit-system', cfg.web?.unit_system || 'imperial');
            applyUnitSystem(cfg.web?.unit_system || 'imperial', true);
            setVal('cfg-map-tile-source', cfg.web?.map_tile_source || 'osm');
            setVal('cfg-map-tile-url', cfg.web?.map_tile_url || '');
            setVal('cfg-map-tile-attribution', cfg.web?.map_tile_attribution || '');
            setVal('cfg-map-tile-max-zoom', cfg.web?.map_tile_max_zoom ?? 19);
            window.pvMap?.setMapTileConfig(cfg.web || {});
            setVal('cfg-web-ghost', cfg.web?.ghost_after_minutes ?? 60);
            window._ghostMinutes = cfg.web?.ghost_after_minutes ?? 60;
            window.pvMap?.ghostStaleMarkers(window._ghostMinutes);
            setVal('cfg-web-expire', cfg.web?.expire_after_minutes ?? 0);
            setVal('cfg-web-pin', cfg.web?.mobile_pin || '');
            setChk('cfg-web-update-check-enabled', cfg.web?.update_check_enabled ?? true);
            setVal('cfg-web-update-check-hours', cfg.web?.update_check_interval_hours ?? 24);
            setChk('cfg-visual-propagation-aura', cfg.web?.visual_propagation_aura ?? true);
            setChk('cfg-visual-path-reveal', cfg.web?.visual_path_reveal ?? true);
            setChk('cfg-visual-map-harmony', cfg.web?.visual_map_harmony ?? true);
            setChk('cfg-visual-condition-backdrop', cfg.web?.visual_condition_backdrop ?? true);
            setChk('cfg-visual-home-marker', cfg.web?.visual_home_marker ?? true);
            setChk('cfg-visual-watched-path-flow', cfg.web?.visual_watched_path_flow ?? true);
            setChk('cfg-visual-activity-moments', cfg.web?.visual_activity_moments ?? true);
            setVal('cfg-visual-packet-animation', cfg.web?.visual_packet_animation || 'basic');
            setVal('cfg-club-display-interval', cfg.web?.club_display_rotation_seconds ?? 20);
            const clubScenes = new Set(cfg.web?.club_display_scenes || ['map', 'propagation', 'weather', 'activity']);
            document.querySelectorAll('input[name="cfg-club-display-scene"]').forEach((input) => {
                input.checked = clubScenes.has(input.value);
            });
            window.pvMap?.setVisualizationConfig?.(cfg.web || {});
            window._expireMinutes = cfg.web?.expire_after_minutes ?? 0;

            // Tracking
            setVal('cfg-packet-retention', cfg.database?.packet_retention_days || 7);
            setVal('cfg-history-retention', cfg.database?.history_retention_days || 30);
            if (window.pvOperator.authenticated) fetch('/api/storage').then(r => r.json()).then(s => { const el = document.getElementById('storage-status'); if (el) el.textContent = `Database: ${(s.size_bytes/1048576).toFixed(1)} MB; ${(s.reusable_bytes/1048576).toFixed(1)} MB reusable. Detailed history: ${s.history_retention_days} days.`; }).catch(() => {});
            setVal('cfg-track-age', Math.round((cfg.tracking?.max_station_age || 0) / 60));
            setVal('cfg-track-cleanup', Math.round((cfg.tracking?.cleanup_interval || 0) / 60));
            setVal('cfg-track-blocked-callsigns', (cfg.tracking?.blocked_callsigns || []).join('\n'));
            setVal('cfg-callbook-provider', cfg.callbook?.provider || 'auto');
            setVal('cfg-callbook-hamqth-user', cfg.callbook?.hamqth_username || '');
            setVal('cfg-callbook-hamqth-pass', cfg.callbook?.hamqth_password || '');
            setVal('cfg-callbook-qrz-user', cfg.callbook?.qrz_username || '');
            setVal('cfg-callbook-qrz-pass', cfg.callbook?.qrz_password || '');
            setVal('cfg-watched-paths', watchedPathsToText(cfg.watched_paths || []));
            applyWatchedBuilderProfileDefaults(cfg.watched_paths || []);
            refreshWatchedAlertTargets(cfg.watched_paths || []);
            setVal('cfg-msg-retention', cfg.messaging?.message_retention_days ?? 30);
            setChk('cfg-msg-sibling-ssids', cfg.messaging?.receive_sibling_ssids ?? true);

            setChk('cfg-status-enabled', cfg.status?.enabled);
            setVal('cfg-status-interval', Math.round((cfg.status?.beacon_interval || 1800) / 60));
            setVal('cfg-status-window', cfg.status?.report_window_minutes ?? 60);
            setVal('cfg-status-max-length', cfg.status?.max_length ?? 67);
            setVal('cfg-status-source', cfg.status?.source || 'dx');
            setVal('cfg-status-dynamic-order', cfg.status?.dynamic_order || 'sequential');
            setVal('cfg-status-dynamic-messages', (cfg.status?.dynamic_messages || []).join('\n'));
            setChk('cfg-status-weather-alerts', cfg.status?.weather_alert_beacon_enabled);
            setVal('cfg-status-weather-cooldown', cfg.status?.weather_alert_cooldown_minutes ?? 30);
            setVal('cfg-status-mode', cfg.status?.mode || 'both');
            setVal('cfg-status-path', cfg.status?.path || 'WIDE1-1');
            refreshStatusDxPreview();

            setChk('cfg-smart-enabled', cfg.smart_beaconing?.enabled);
            setVal('cfg-smart-slow', Math.round((cfg.smart_beaconing?.slow_interval || 1800) / 60));
            setVal('cfg-smart-fast', Math.round((cfg.smart_beaconing?.fast_interval || 120) / 60));
            setVal('cfg-smart-speed', cfg.smart_beaconing?.speed_threshold_mph ?? 10);

            setChk('cfg-bulletins-enabled', cfg.bulletins?.enabled);
            setVal('cfg-bulletins-interval', Math.round((cfg.bulletins?.interval || 1800) / 60));
            setVal('cfg-bulletins-mode', cfg.bulletins?.mode || 'both');
            setVal('cfg-bulletins-path', cfg.bulletins?.path || 'WIDE1-1');
            setVal('cfg-bulletins-items', (cfg.bulletins?.items || []).map((item) => `${item.id || '1'}|${item.text || ''}`).join('\n'));

            setChk('cfg-objects-enabled', cfg.aprs_objects?.enabled);
            setVal('cfg-objects-interval', Math.round((cfg.aprs_objects?.interval || 1800) / 60));
            setVal('cfg-objects-mode', cfg.aprs_objects?.mode || 'both');
            setVal('cfg-objects-path', cfg.aprs_objects?.path || 'WIDE1-1');
            setVal('cfg-objects-items', (cfg.aprs_objects?.items || []).map((item) => [
                item.name || '',
                item.latitude ?? 0,
                item.longitude ?? 0,
                item.symbol_table || '/',
                item.symbol_code || 'r',
                item.comment || '',
                item.enabled ?? true,
                item.active ?? item.live ?? true,
                item.permanent ?? false,
                item.scope || 'global',
                item.speed_mph ?? 0,
                item.course_deg ?? 0,
                item.frequency || '',
                item.tone || '',
                item.duplex || '',
                item.qru || '',
                item.path || '',
                item.mode || '',
                item.overlay || '',
            ].join('|')).join('\n'));
            refreshScheduledControls();

            setChk('cfg-wxnow-enabled', cfg.wxnow?.enabled);
            setVal('cfg-wxnow-file', cfg.wxnow?.file_path || '');
            setVal('cfg-wxnow-ssid', cfg.wxnow?.ssid ?? 13);
            setVal('cfg-wxnow-interval', Math.round((cfg.wxnow?.beacon_interval || 600) / 60));
            setVal('cfg-wxnow-max-age', cfg.wxnow?.max_age_minutes ?? 15);
            setVal('cfg-wxnow-mode', cfg.wxnow?.mode || 'both');
            setVal('cfg-wxnow-path', cfg.wxnow?.path || 'WIDE1-1');
            setVal('cfg-wxnow-position', String(cfg.wxnow?.include_position ?? true));
            refreshWxNowStatus();

            // Alerts
            setChk('cfg-alerts-enabled', cfg.alerts?.enabled);
            setChk('cfg-alerts-anomaly-enabled', cfg.alerts?.anomaly_alert_enabled ?? true);
            setChk('cfg-alerts-es-enabled', cfg.alerts?.sporadic_e_alert_enabled ?? true);
            setVal('cfg-alerts-my-min-stations', cfg.alerts?.my_min_stations);
            setVal('cfg-alerts-my-min-dist', Math.round(window.distToDisplay(cfg.alerts?.my_min_distance_km || 0)));
            setVal('cfg-alerts-reg-min-stations', cfg.alerts?.regional_min_stations);
            setVal('cfg-alerts-reg-min-dist', Math.round(window.distToDisplay(cfg.alerts?.regional_min_distance_km || 0)));
            setVal('cfg-alerts-cooldown', Math.round((cfg.alerts?.cooldown_seconds || 0) / 60));
            setVal('cfg-alerts-quiet-start', cfg.alerts?.quiet_start || '');
            setVal('cfg-alerts-quiet-end', cfg.alerts?.quiet_end || '');
            setVal('cfg-alerts-audio-device', cfg.alerts?.audio_output_device_id || '');
            window.pvAlertAudio?.refreshOutputDevices(cfg.alerts?.audio_output_device_id || '');
            ALERT_AUDIO_SLOTS.forEach(([key]) => {
                window.pvAlertAudio?.setSlot(key, cfg.alerts?.[ALERT_AUDIO_FIELD_BY_KEY[key]] || '');
            });

            // Propagation meters
            setVal('cfg-prop-my-count', cfg.propagation?.my_station_full_count ?? 10);
            setVal('cfg-prop-my-dist', Math.round(window.distToDisplay(cfg.propagation?.my_station_full_dist_km || 200)));
            setVal('cfg-prop-reg-count', cfg.propagation?.regional_full_count ?? 10);
            setVal('cfg-prop-reg-dist', Math.round(window.distToDisplay(cfg.propagation?.regional_full_dist_km || 200)));
            setChk('cfg-prop-psk-enabled', cfg.propagation?.psk_reporter_enabled ?? false);
            setVal('cfg-prop-psk-window', cfg.propagation?.psk_reporter_window_minutes ?? 30);
            setChk('cfg-alerts-msg-discord', cfg.alerts?.msg_discord_enabled);
            setChk('cfg-alerts-msg-email', cfg.alerts?.msg_email_enabled);
            setChk('cfg-alerts-msg-sms', cfg.alerts?.msg_sms_enabled);
            setChk('cfg-alerts-discord', cfg.alerts?.discord_enabled);
            setVal('cfg-alerts-discord-url', cfg.alerts?.discord_webhook_url);
            setChk('cfg-alerts-email', cfg.alerts?.email_enabled);
            setVal('cfg-alerts-smtp', cfg.alerts?.email_smtp_server);
            setVal('cfg-alerts-smtp-port', cfg.alerts?.email_smtp_port);
            setVal('cfg-alerts-email-from', cfg.alerts?.email_from);
            setVal('cfg-alerts-email-to', cfg.alerts?.email_to);
            setVal('cfg-alerts-email-pw', cfg.alerts?.email_password);
            setChk('cfg-alerts-sms', cfg.alerts?.sms_enabled);
            setVal('cfg-alerts-sms-addr', cfg.alerts?.sms_gateway_address);

            // Weather
            setChk('cfg-wx-enabled', cfg.weather?.enabled);
            setVal('cfg-wx-location', cfg.weather?.location_code);
            setVal('cfg-wx-current-provider', cfg.weather?.current_provider || 'open_meteo');
            setChk('cfg-wx-wxnow-conditions', cfg.weather?.wxnow_condition_fallback_enabled ?? true);
            setVal('cfg-wx-alert-provider', normalizeWeatherAlertProvider(cfg.weather?.alert_provider || 'auto'));
            setVal('cfg-wx-weatherbit-key', cfg.weather?.weatherbit_api_key || '');
            setVal('cfg-wx-weatherbit-poll', cfg.weather?.weatherbit_poll_minutes ?? 30);
            setVal('cfg-wx-range', cfg.weather?.alert_range_miles);
            setVal('cfg-wx-refresh', cfg.weather?.refresh_minutes);
            setChk('cfg-wx-radar-enabled', cfg.weather?.radar_enabled);
            setVal('cfg-wx-radar-provider', cfg.weather?.radar_provider || 'rainviewer');
            setVal('cfg-wx-radar-custom-url', cfg.weather?.radar_custom_url || '');
            setVal('cfg-wx-radar-custom-layer', cfg.weather?.radar_custom_layer || '');
            setVal('cfg-wx-radar-custom-attribution', cfg.weather?.radar_custom_attribution || '');
            setVal('cfg-wx-radar-custom-key', cfg.weather?.radar_custom_api_key || '');
            setVal('cfg-wx-radar-opacity', cfg.weather?.radar_opacity ?? 0.55);
            setChk('cfg-wx-radar-animate', cfg.weather?.radar_animate ?? true);
            setChk('cfg-wx-satellite-enabled', cfg.weather?.satellite_imagery_enabled);
            setVal('cfg-wx-satellite-opacity', cfg.weather?.satellite_imagery_opacity ?? 0.35);
            setChk('cfg-wx-info-banner-enabled', cfg.weather?.weather_info_banner_enabled ?? true);
            setChk('cfg-wx-alert-discord', cfg.weather?.weather_alert_discord_enabled);
            setChk('cfg-wx-alert-email', cfg.weather?.weather_alert_email_enabled);
            setChk('cfg-wx-alert-sms', cfg.weather?.weather_alert_sms_enabled);
            setChk('cfg-wx-lightning-enabled', cfg.weather?.lightning_enabled);
            setVal('cfg-wx-lightning-satellite', cfg.weather?.lightning_satellite || 'auto');
            setVal('cfg-wx-lightning-history', cfg.weather?.lightning_history_minutes ?? 10);
            setVal('cfg-wx-lightning-opacity', cfg.weather?.lightning_opacity ?? 0.8);
            setChk('cfg-wx-lightning-alert-enabled', cfg.weather?.lightning_alert_enabled);
            setVal('cfg-wx-lightning-radius', cfg.weather?.lightning_alert_radius_miles ?? 25);
            setVal('cfg-wx-lightning-cooldown', cfg.weather?.lightning_alert_cooldown_minutes ?? 30);
            setChk('cfg-wx-lightning-card-enabled', cfg.weather?.lightning_info_card_enabled ?? true);
            setChk('cfg-wx-lightning-alert-discord', cfg.weather?.lightning_alert_discord_enabled);
            setChk('cfg-wx-lightning-alert-email', cfg.weather?.lightning_alert_email_enabled);
            setChk('cfg-wx-lightning-alert-sms', cfg.weather?.lightning_alert_sms_enabled);
            setChk('cfg-wx-alert-overlay-enabled', cfg.weather?.alert_overlay_enabled);
            setVal('cfg-wx-alert-overlay-range', cfg.weather?.alert_overlay_range_miles ?? 80);
            setCheckboxGroupValues('cfg-wx-alert-group', cfg.weather?.alert_overlay_groups);
            setVal('cfg-wx-alert-scope-mode', cfg.weather?.alert_scope_mode || 'point');
            setVal('cfg-wx-alert-scope-zone', cfg.weather?.alert_scope_zone || '');
            setChk('cfg-wx-elevated-enabled', cfg.weather?.elevated_alert_polling_enabled);
            setVal('cfg-wx-elevated-seconds', cfg.weather?.elevated_alert_polling_seconds ?? 60);
            setVal('cfg-wx-elevated-cooldown', cfg.weather?.elevated_alert_cooldown_minutes ?? 15);
            setElevatedTriggerEvents(cfg.weather?.elevated_trigger_events || []);
            setChk('cfg-wx-alert-symbol', cfg.weather?.weather_alert_symbol_enabled);
            setChk('cfg-space-weather-enabled', cfg.weather?.space_weather_enabled ?? true);
            setChk('cfg-space-weather-alert-enabled', cfg.weather?.space_weather_alert_enabled ?? false);
            setVal('cfg-space-weather-min-kp', cfg.weather?.space_weather_alert_min_kp ?? 5);
            setVal('cfg-space-weather-cooldown', cfg.weather?.space_weather_alert_cooldown_minutes ?? 60);
            setChk('cfg-space-weather-discord', cfg.weather?.space_weather_alert_discord_enabled ?? false);
            setChk('cfg-space-weather-email', cfg.weather?.space_weather_alert_email_enabled ?? false);
            setChk('cfg-space-weather-sms', cfg.weather?.space_weather_alert_sms_enabled ?? false);
            updateWeatherOverlayOpacityLabel();
            updateWeatherAlertGroupSummary();
            updateElevatedTriggerSummary();
            updateRadarProviderUi();
            updateWeatherProviderUi();
            updateWeatherAlertScopePreview();

            // MQTT
            setChk('cfg-mqtt-enabled', cfg.mqtt?.enabled);
            setVal('cfg-mqtt-broker', cfg.mqtt?.broker);
            setVal('cfg-mqtt-port', cfg.mqtt?.port);
            setVal('cfg-mqtt-topic', cfg.mqtt?.topic_prefix);
            setVal('cfg-mqtt-user', cfg.mqtt?.username);
            setVal('cfg-mqtt-pass', '');
            document.getElementById('cfg-mqtt-pass').placeholder = cfg.mqtt?.password
                ? 'Password saved; leave blank to keep' : '(optional)';
            setChk('cfg-mqtt-discovery', cfg.mqtt?.discovery_enabled);
            setVal('cfg-mqtt-discovery-prefix', cfg.mqtt?.discovery_prefix || 'homeassistant');
            setVal('cfg-mqtt-device-name', cfg.mqtt?.device_name || 'APRS PropView');
            setVal('cfg-mqtt-device-id', cfg.mqtt?.device_id || 'aprs_propview');
            setVal('cfg-mqtt-watched-callsigns', (cfg.mqtt?.watched_callsigns || []).join('\n'));

        } catch (e) {
            console.error('Failed to load settings:', e);
        } finally {
            settingsLoading = false;
            clearSettingsDirty();
            setTextById('settings-action-freshness', `Loaded ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
            captureSettingsSnapshots();
            updateFirstRunChecklist();
            loadTransmitHistory();
            document.dispatchEvent(new CustomEvent('pvsettingsloaded', { detail: { config: serverConfig } }));
            const statusEl = document.getElementById('settings-status');
            if (statusEl && statusEl.classList.contains('dirty')) {
                statusEl.style.display = 'none';
            }
        }

        // Update icon picker preview with loaded symbol
        window.pvIconPicker.updatePreviewFromConfig();
    }
    window.pvReloadSavedSettings = loadSettings;

    function collectAlertSettings() {
        return {
            enabled: getChk('cfg-alerts-enabled'),
            anomaly_alert_enabled: getChk('cfg-alerts-anomaly-enabled'),
            sporadic_e_alert_enabled: getChk('cfg-alerts-es-enabled'),
            my_min_stations: getVal('cfg-alerts-my-min-stations'),
            my_min_distance_km: Math.round(window.displayToDist(parseFloat(getVal('cfg-alerts-my-min-dist')) || 0)),
            regional_min_stations: getVal('cfg-alerts-reg-min-stations'),
            regional_min_distance_km: Math.round(window.displayToDist(parseFloat(getVal('cfg-alerts-reg-min-dist')) || 0)),
            cooldown_seconds: (parseInt(getVal('cfg-alerts-cooldown')) || 0) * 60,
            quiet_start: getVal('cfg-alerts-quiet-start') || '',
            quiet_end: getVal('cfg-alerts-quiet-end') || '',
            msg_notify_enabled: getChk('cfg-alerts-msg-discord') || getChk('cfg-alerts-msg-email') || getChk('cfg-alerts-msg-sms'),
            msg_discord_enabled: getChk('cfg-alerts-msg-discord'),
            msg_email_enabled: getChk('cfg-alerts-msg-email'),
            msg_sms_enabled: getChk('cfg-alerts-msg-sms'),
            audio_output_device_id: getVal('cfg-alerts-audio-device') || '',
            audio_my_station_opening_file: getVal('cfg-alerts-audio-value-my_station_opening') || '',
            audio_regional_watch_file: getVal('cfg-alerts-audio-value-regional_watch') || '',
            audio_first_heard_file: getVal('cfg-alerts-audio-value-first_heard') || '',
            audio_anomaly_file: getVal('cfg-alerts-audio-value-anomaly') || '',
            audio_sporadic_e_file: getVal('cfg-alerts-audio-value-sporadic_e') || '',
            audio_message_received_file: getVal('cfg-alerts-audio-value-message_received') || '',
            audio_weather_warning_file: getVal('cfg-alerts-audio-value-weather_warning') || '',
            audio_weather_watch_file: getVal('cfg-alerts-audio-value-weather_watch') || '',
            discord_enabled: getChk('cfg-alerts-discord'),
            discord_webhook_url: getVal('cfg-alerts-discord-url'),
            email_enabled: getChk('cfg-alerts-email'),
            email_smtp_server: getVal('cfg-alerts-smtp'),
            email_smtp_port: getVal('cfg-alerts-smtp-port'),
            email_from: getVal('cfg-alerts-email-from'),
            email_to: getVal('cfg-alerts-email-to'),
            email_password: getVal('cfg-alerts-email-pw'),
            sms_enabled: getChk('cfg-alerts-sms'),
            sms_gateway_address: getVal('cfg-alerts-sms-addr'),
        };
    }

    function watchedPathsToText(paths) {
        const awareness = (item) => [
            item.watch_weather_enabled ? 1 : 0,
            item.watch_lightning_enabled ? 1 : 0,
            item.watch_alert_radius_miles ?? 25,
            item.watch_alert_cooldown_minutes ?? 30,
            item.watch_discord_enabled ? 1 : 0,
            item.watch_email_enabled ? 1 : 0,
            item.watch_sms_enabled ? 1 : 0,
        ];
        return (paths || []).map((item) => {
            if (item.grid) {
                return [
                    item.callsign || '',
                    item.grid || '',
                    item.band || '2m',
                    item.min_confidence || 'medium',
                    item.mode || '',
                    item.frequency_mhz || '',
                    item.my_antenna_height_m ?? 10,
                    item.target_antenna_height_m ?? 10,
                    item.my_tx_power_w ?? 50,
                    item.my_antenna_gain_dbi ?? 0,
                    item.target_area_radius_km ?? 100,
                    ...awareness(item),
                ].join('|');
            }
            return [
                item.callsign || '',
                item.latitude ?? '',
                item.longitude ?? '',
                item.band || '2m',
                item.min_confidence || 'medium',
                item.mode || '',
                item.frequency_mhz || '',
                item.my_antenna_height_m ?? 10,
                item.target_antenna_height_m ?? 10,
                item.my_tx_power_w ?? 50,
                item.my_antenna_gain_dbi ?? 0,
                item.target_area_radius_km ?? 100,
                ...awareness(item),
            ].join('|');
        }).join('\n');
    }

    function metersToFeet(meters) {
        return Math.round((parseFloat(meters) || 0) * 3.28084);
    }

    function feetToMeters(feet) {
        return Math.round((parseFloat(feet) || 0) / 3.28084 * 10) / 10;
    }

    function applyWatchedBuilderProfileDefaults(paths) {
        const first = (paths || []).find((item) => item && item.callsign);
        setVal('watched-builder-my-height-ft', metersToFeet(first?.my_antenna_height_m ?? 10));
        setVal('watched-builder-target-height-ft', metersToFeet(first?.target_antenna_height_m ?? 10));
        setVal('watched-builder-power-w', first?.my_tx_power_w ?? 50);
        setVal('watched-builder-gain-dbi', first?.my_antenna_gain_dbi ?? 0);
        setVal('watched-builder-radius-km', first?.target_area_radius_km ?? 100);
    }

    function collectWatchedPaths() {
        return (getVal('cfg-watched-paths') || '')
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
                const parts = line.split('|').map((part) => part.trim());
                const second = parts[1] || '';
                const secondIsLat = /^-?\d+(\.\d+)?$/.test(second);
                if (!secondIsLat) {
                    return {
                        enabled: true,
                        callsign: (parts[0] || '').toUpperCase(),
                        grid: second.toUpperCase(),
                        latitude: 0,
                        longitude: 0,
                        band: parts[2] || '2m',
                        min_confidence: (parts[3] || 'medium').toLowerCase(),
                        mode: parts[4] || '',
                        frequency_mhz: parts[5] || '0',
                        my_antenna_height_m: parts[6] || '10',
                        target_antenna_height_m: parts[7] || '10',
                        my_tx_power_w: parts[8] || '50',
                        my_antenna_gain_dbi: parts[9] || '0',
                        target_area_radius_km: parts[10] || '100',
                        watch_weather_enabled: parts[11] === '1',
                        watch_lightning_enabled: parts[12] === '1',
                        watch_alert_radius_miles: parts[13] || '25',
                        watch_alert_cooldown_minutes: parts[14] || '30',
                        watch_discord_enabled: parts[15] === '1',
                        watch_email_enabled: parts[16] === '1',
                        watch_sms_enabled: parts[17] === '1',
                    };
                }
                return {
                    enabled: true,
                    callsign: (parts[0] || '').toUpperCase(),
                    latitude: parts[1] || '0',
                    longitude: parts[2] || '0',
                    band: parts[3] || '2m',
                    min_confidence: (parts[4] || 'medium').toLowerCase(),
                    mode: parts[5] || '',
                    frequency_mhz: parts[6] || '0',
                    my_antenna_height_m: parts[7] || '10',
                    target_antenna_height_m: parts[8] || '10',
                    my_tx_power_w: parts[9] || '50',
                    my_antenna_gain_dbi: parts[10] || '0',
                    target_area_radius_km: parts[11] || '100',
                    watch_weather_enabled: parts[12] === '1',
                    watch_lightning_enabled: parts[13] === '1',
                    watch_alert_radius_miles: parts[14] || '25',
                    watch_alert_cooldown_minutes: parts[15] || '30',
                    watch_discord_enabled: parts[16] === '1',
                    watch_email_enabled: parts[17] === '1',
                    watch_sms_enabled: parts[18] === '1',
                };
            });
    }

    function loadWatchedAlertTarget() {
        const select = document.getElementById('watched-alert-target');
        const controls = document.getElementById('watched-alert-controls');
        const empty = document.getElementById('watched-alert-empty');
        const paths = collectWatchedPaths();
        const selected = paths.find((item) => item.callsign === select?.value);
        if (controls) controls.hidden = !selected;
        if (empty) empty.hidden = Boolean(selected);
        if (!selected) return;
        setChk('cfg-watched-alert-weather', selected.watch_weather_enabled);
        setChk('cfg-watched-alert-lightning', selected.watch_lightning_enabled);
        setVal('cfg-watched-alert-radius', selected.watch_alert_radius_miles || 25);
        setVal('cfg-watched-alert-cooldown', selected.watch_alert_cooldown_minutes || 30);
        setChk('cfg-watched-alert-discord', selected.watch_discord_enabled);
        setChk('cfg-watched-alert-email', selected.watch_email_enabled);
        setChk('cfg-watched-alert-sms', selected.watch_sms_enabled);
    }

    function refreshWatchedAlertTargets(paths = collectWatchedPaths(), preferred = '') {
        const select = document.getElementById('watched-alert-target');
        if (!select) return;
        const previous = preferred || select.value;
        select.replaceChildren();
        (paths || []).forEach((item) => {
            if (!item?.callsign) return;
            const option = document.createElement('option');
            option.value = item.callsign;
            option.textContent = item.callsign;
            select.appendChild(option);
        });
        select.disabled = !select.options.length;
        if (Array.from(select.options).some((option) => option.value === previous)) select.value = previous;
        loadWatchedAlertTarget();
    }

    function applyWatchedAlertSettings() {
        const select = document.getElementById('watched-alert-target');
        const target = select?.value;
        if (!target) return;
        const paths = collectWatchedPaths();
        const selected = paths.find((item) => item.callsign === target);
        if (!selected) return;
        selected.watch_weather_enabled = getChk('cfg-watched-alert-weather');
        selected.watch_lightning_enabled = getChk('cfg-watched-alert-lightning');
        selected.watch_alert_radius_miles = Math.max(1, Math.min(500, parseFloat(getVal('cfg-watched-alert-radius')) || 25));
        selected.watch_alert_cooldown_minutes = Math.max(1, Math.min(1440, parseInt(getVal('cfg-watched-alert-cooldown')) || 30));
        selected.watch_discord_enabled = getChk('cfg-watched-alert-discord');
        selected.watch_email_enabled = getChk('cfg-watched-alert-email');
        selected.watch_sms_enabled = getChk('cfg-watched-alert-sms');
        setVal('cfg-watched-paths', watchedPathsToText(paths));
        refreshWatchedAlertTargets(paths, target);
    }

    function watchedPathLineFromBuilder() {
        const callsign = (getVal('watched-builder-callsign') || '').trim().toUpperCase();
        const grid = (getVal('watched-builder-grid') || '').trim().toUpperCase();
        const lat = (getVal('watched-builder-lat') || '').trim();
        const lon = (getVal('watched-builder-lon') || '').trim();
        const band = getVal('watched-builder-band') || '2m';
        const confidence = getVal('watched-builder-confidence') || 'medium';
        const mode = getVal('watched-builder-mode') || '';
        const frequency = getVal('watched-builder-frequency') || '';
        const myHeightM = feetToMeters(getVal('watched-builder-my-height-ft') || '33');
        const targetHeightM = feetToMeters(getVal('watched-builder-target-height-ft') || '33');
        const powerW = Math.max(0.1, parseFloat(getVal('watched-builder-power-w')) || 50);
        const gainDbi = Math.max(-20, Math.min(30, parseFloat(getVal('watched-builder-gain-dbi')) || 0));
        const radiusKm = Math.max(10, Math.min(500, parseFloat(getVal('watched-builder-radius-km')) || 100));
        const awareness = [0, 0, 25, 30, 0, 0, 0];
        if (!callsign || callsign.length > 24 || /[|\r\n]/.test(callsign)) {
            throw new Error('Enter a target station callsign or short area label.');
        }
        if (grid) {
            return [callsign, grid, band, confidence, mode, frequency, myHeightM, targetHeightM, powerW, gainDbi, radiusKm, ...awareness].join('|');
        }
        if (!lat || !lon || Number.isNaN(parseFloat(lat)) || Number.isNaN(parseFloat(lon))) {
            throw new Error('Lookup a station or enter a grid/latitude/longitude.');
        }
        return [callsign, lat, lon, band, confidence, mode, frequency, myHeightM, targetHeightM, powerW, gainDbi, radiusKm, ...awareness].join('|');
    }

    function setWatchedBuilderResult(message, type = '') {
        const el = document.getElementById('watched-builder-result');
        if (!el) return;
        el.className = `watched-builder-result ${type}`.trim();
        el.textContent = message;
    }

    function applyWatchedBandDefaults() {
        const band = getVal('watched-builder-band') || '2m';
        const mode = getVal('watched-builder-mode') || '';
        const frequencyByBand = {
            '6m': mode === 'FT8' ? '50.313' : '50.125',
            '2m': mode === 'FT8' ? '144.174' : mode === 'MSK144' ? '144.150' : '144.200',
            '1.25m': '222.100',
            '70cm': '432.100',
            '33cm': '902.100',
        };
        setVal('watched-builder-frequency', frequencyByBand[band] || '');
    }

    async function lookupWatchedPathCallsign() {
        const button = document.getElementById('btn-watched-lookup');
        const callsign = (getVal('watched-builder-callsign') || '').trim().toUpperCase();
        if (!callsign) {
            setWatchedBuilderResult('Enter a callsign to look up.', 'error');
            return;
        }
        if (button) button.disabled = true;
        setWatchedBuilderResult(`Looking up ${callsign}...`);
        try {
            const resp = await fetch('/api/callbook/lookup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ callsign }),
            });
            const data = await resp.json();
            if (!resp.ok || !data.success) {
                throw new Error(data.message || 'Lookup did not return a usable station location.');
            }
            setVal('watched-builder-callsign', data.callsign || callsign);
            setVal('watched-builder-grid', data.grid || '');
            setVal('watched-builder-lat', data.latitude ?? '');
            setVal('watched-builder-lon', data.longitude ?? '');
            const where = [data.qth, data.state, data.country].filter(Boolean).join(', ');
            const location = data.grid
                ? `${data.grid}${data.latitude != null && data.longitude != null ? `, ${data.latitude.toFixed(4)}, ${data.longitude.toFixed(4)}` : ''}`
                : `${data.latitude?.toFixed?.(4) || ''}, ${data.longitude?.toFixed?.(4) || ''}`;
            setWatchedBuilderResult(
                `${data.callsign || callsign} from ${(data.source || 'callbook').toUpperCase()}: ${location}${where ? ` (${where})` : ''}${data.source_note ? ` - ${data.source_note}` : ''}`,
                'success',
            );
        } catch (e) {
            setWatchedBuilderResult(e.message || 'Lookup failed.', 'error');
        } finally {
            if (button) button.disabled = false;
        }
    }

    function addWatchedPathFromBuilder() {
        try {
            const line = watchedPathLineFromBuilder();
            const textarea = document.getElementById('cfg-watched-paths');
            if (!textarea) return;
            const existing = (textarea.value || '')
                .split(/\r?\n/)
                .map((item) => item.trim())
                .filter(Boolean);
            const base = line.split('|')[0];
            const withoutSameCall = existing.filter((item) => item.split('|')[0].toUpperCase() !== base);
            textarea.value = [...withoutSameCall, line].join('\n');
            refreshWatchedAlertTargets(collectWatchedPaths(), base);
            markSettingsDirty();
            setWatchedBuilderResult(`${base} added to watched paths. Save settings to apply it.`, 'success');
        } catch (e) {
            setWatchedBuilderResult(e.message || 'Could not add watched path.', 'error');
        }
    }

    function initWatchedPathBuilder() {
        document.getElementById('btn-watched-lookup')?.addEventListener('click', lookupWatchedPathCallsign);
        document.getElementById('btn-watched-add')?.addEventListener('click', addWatchedPathFromBuilder);
        document.getElementById('watched-alert-target')?.addEventListener('change', loadWatchedAlertTarget);
        document.querySelectorAll('#watched-alert-controls input').forEach((control) => {
            control.addEventListener('change', applyWatchedAlertSettings);
        });
        document.getElementById('cfg-watched-paths')?.addEventListener('change', () => refreshWatchedAlertTargets());
        document.getElementById('watched-builder-band')?.addEventListener('change', applyWatchedBandDefaults);
        document.getElementById('watched-builder-mode')?.addEventListener('change', applyWatchedBandDefaults);
        document.getElementById('watched-builder-callsign')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                lookupWatchedPathCallsign();
            }
        });
        document.getElementById('watched-builder-callsign')?.addEventListener('input', () => {
            document.getElementById('watched-builder-target-row')?.classList.remove('needs-label');
        });
        window.addEventListener('pvgridselect', (event) => {
            const selected = event.detail || {};
            setVal('watched-builder-grid', selected.locator || '');
            setVal('watched-builder-lat', Number(selected.center?.[0]).toFixed(5));
            setVal('watched-builder-lon', Number(selected.center?.[1]).toFixed(5));
            document.querySelector('.tab-btn[data-tab="tab-settings"]')?.click();
            window.pvActivateSettingsCategory?.('propagation');
            const section = document.querySelector('[data-settings-key="watched-paths"]');
            section?.classList.remove('collapsed');
            section?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            const targetRow = document.getElementById('watched-builder-target-row');
            const targetInput = document.getElementById('watched-builder-callsign');
            targetRow?.classList.add('needs-label');
            targetInput?.focus({ preventScroll: true });
            setWatchedBuilderResult(`${selected.locator} selected. Enter a target station or area label in the highlighted field below, then add the watched path.`, 'success');
            markSettingsDirty();
        });
    }

    async function saveSettings() {
        const buttons = Array.from(document.querySelectorAll('.btn-save-settings'));
        const statusEl = document.getElementById('settings-status');
        const invalidControl = Array.from(document.querySelectorAll('.settings-section input, .settings-section select, .settings-section textarea'))
            .find((control) => !control.disabled && !control.checkValidity());
        if (invalidControl) {
            const section = invalidControl.closest('.settings-section');
            window.pvActivateSettingsCategory?.(section?.dataset.settingsCategory || 'overview');
            section?.classList.remove('collapsed');
            section?.classList.add('settings-section-invalid');
            setTimeout(() => invalidControl.reportValidity(), 0);
            if (statusEl) {
                statusEl.style.display = 'block';
                statusEl.className = 'settings-status error';
                statusEl.textContent = 'Please correct the highlighted setting before saving.';
            }
            return;
        }
        document.querySelectorAll('.settings-section-invalid').forEach((section) => {
            section.classList.remove('settings-section-invalid');
        });
        buttons.forEach((btn) => { btn.disabled = true; });

        const body = {
            station: {
                callsign: (getVal('cfg-callsign') || '').toUpperCase(),
                ssid: getVal('cfg-ssid'),
                latitude: getVal('cfg-latitude'),
                longitude: getVal('cfg-longitude'),
                symbol_table: getVal('cfg-symbol-table'),
                symbol_code: getVal('cfg-symbol-code'),
                phg: (getVal('cfg-phg') || '').toUpperCase(),
                equipment: getVal('cfg-equipment'),
                comment: getVal('cfg-comment'),
                beacon_interval: (parseInt(getVal('cfg-beacon-interval')) || 0) * 60,
                beacon_path: getVal('cfg-beacon-path'),
            },
            digipeater: {
                enabled: getChk('cfg-digi-enabled'),
                aliases: getVal('cfg-digi-aliases'),
                dedupe_interval: Math.round((parseFloat(getVal('cfg-digi-dedupe')) || 0) * 60),
            },
            igate: {
                enabled: getChk('cfg-igate-enabled'),
                rf_to_is: getChk('cfg-igate-rf2is'),
                is_to_rf: getChk('cfg-igate-is2rf'),
            },
            aprs_is: {
                enabled: getChk('cfg-is-enabled'),
                server: getVal('cfg-is-server'),
                port: getVal('cfg-is-port'),
                passcode: getVal('cfg-is-passcode'),
                filter: buildFilterString(),
            },
            rf_ports: collectRfPorts(),
            gps: {
                enabled: getChk('cfg-gps-enabled'),
                source: getVal('cfg-gps-source') || 'browser',
                map_update_enabled: getChk('cfg-gps-map-update'),
                update_station_position: getVal('cfg-gps-update-station') === 'true',
                station_position_locked: getChk('cfg-gps-position-locked'),
                serial_port: getVal('cfg-gps-serial-port') || 'COM4',
                serial_baudrate: parseInt(getVal('cfg-gps-serial-baud')) || 9600,
                tcp_host: getVal('cfg-gps-tcp-host') || '127.0.0.1',
                tcp_port: parseInt(getVal('cfg-gps-tcp-port')) || 10110,
                udp_host: getVal('cfg-gps-udp-host') || '0.0.0.0',
                udp_port: parseInt(getVal('cfg-gps-udp-port')) || 10110,
                gpsd_host: getVal('cfg-gps-gpsd-host') || '127.0.0.1',
                gpsd_port: parseInt(getVal('cfg-gps-gpsd-port')) || 2947,
            },
            web: {
                host: getVal('cfg-web-host'),
                port: getVal('cfg-web-port'),
                launch_browser: getVal('cfg-web-launch-browser') || '',
                font_family: getVal('cfg-web-font') || '',
                unit_system: getVal('cfg-unit-system') || 'imperial',
                map_tile_source: getVal('cfg-map-tile-source') || 'osm',
                map_tile_url: getVal('cfg-map-tile-url') || '',
                map_tile_attribution: getVal('cfg-map-tile-attribution') || '',
                map_tile_max_zoom: parseInt(getVal('cfg-map-tile-max-zoom')) || 19,
                ghost_after_minutes: parseInt(getVal('cfg-web-ghost')) || 0,
                expire_after_minutes: parseInt(getVal('cfg-web-expire')) || 0,
                mobile_pin: getVal('cfg-web-pin') || '',
                update_check_enabled: getChk('cfg-web-update-check-enabled'),
                update_check_interval_hours: parseInt(getVal('cfg-web-update-check-hours')) || 24,
                visual_propagation_aura: getChk('cfg-visual-propagation-aura'),
                visual_path_reveal: getChk('cfg-visual-path-reveal'),
                visual_map_harmony: getChk('cfg-visual-map-harmony'),
                visual_condition_backdrop: getChk('cfg-visual-condition-backdrop'),
                visual_home_marker: getChk('cfg-visual-home-marker'),
                visual_watched_path_flow: getChk('cfg-visual-watched-path-flow'),
                visual_activity_moments: getChk('cfg-visual-activity-moments'),
                visual_packet_animation: getVal('cfg-visual-packet-animation') || 'basic',
                club_display_rotation_seconds: parseInt(getVal('cfg-club-display-interval')) || 20,
                club_display_scenes: Array.from(document.querySelectorAll('input[name="cfg-club-display-scene"]:checked')).map((input) => input.value),
            },
            database: {
                packet_retention_days: Number(getVal("cfg-packet-retention")),
                history_retention_days: Number(getVal("cfg-history-retention")),
            },
            tracking: {
                max_station_age: (parseInt(getVal('cfg-track-age')) || 0) * 60,
                cleanup_interval: (parseInt(getVal('cfg-track-cleanup')) || 0) * 60,
                blocked_callsigns: (getVal('cfg-track-blocked-callsigns') || '')
                    .split(/[\s,]+/)
                    .map((call) => call.trim().toUpperCase())
                    .filter(Boolean),
            },
            callbook: {
                provider: getVal('cfg-callbook-provider') || 'auto',
                hamqth_username: getVal('cfg-callbook-hamqth-user') || '',
                hamqth_password: getVal('cfg-callbook-hamqth-pass') || '',
                qrz_username: getVal('cfg-callbook-qrz-user') || '',
                qrz_password: getVal('cfg-callbook-qrz-pass') || '',
            },
            watched_paths: collectWatchedPaths(),
            messaging: {
                message_retention_days: parseInt(getVal('cfg-msg-retention')) || 30,
                receive_sibling_ssids: getChk('cfg-msg-sibling-ssids'),
            },
            status: {
                enabled: getChk('cfg-status-enabled'),
                beacon_interval: (parseInt(getVal('cfg-status-interval')) || 30) * 60,
                mode: getVal('cfg-status-mode') || 'both',
                path: getVal('cfg-status-path') || '',
                report_window_minutes: parseInt(getVal('cfg-status-window')) || 60,
                max_length: parseInt(getVal('cfg-status-max-length')) || 67,
                source: getVal('cfg-status-source') || 'dx',
                dynamic_order: getVal('cfg-status-dynamic-order') || 'sequential',
                dynamic_messages: (getVal('cfg-status-dynamic-messages') || '')
                    .split(/\r?\n/)
                    .map((line) => line.trim())
                    .filter(Boolean),
                weather_alert_beacon_enabled: getChk('cfg-status-weather-alerts'),
                weather_alert_cooldown_minutes: parseInt(getVal('cfg-status-weather-cooldown')) || 30,
            },
            smart_beaconing: {
                enabled: getChk('cfg-smart-enabled'),
                slow_interval: (parseInt(getVal('cfg-smart-slow')) || 30) * 60,
                fast_interval: (parseInt(getVal('cfg-smart-fast')) || 2) * 60,
                speed_threshold_mph: parseFloat(getVal('cfg-smart-speed')) || 10,
            },
            bulletins: {
                enabled: getChk('cfg-bulletins-enabled'),
                interval: (parseInt(getVal('cfg-bulletins-interval')) || 30) * 60,
                mode: getVal('cfg-bulletins-mode') || 'both',
                path: getVal('cfg-bulletins-path') || '',
                items: getVal('cfg-bulletins-items') || '',
            },
            aprs_objects: {
                enabled: getChk('cfg-objects-enabled'),
                interval: (parseInt(getVal('cfg-objects-interval')) || 30) * 60,
                mode: getVal('cfg-objects-mode') || 'both',
                path: getVal('cfg-objects-path') || '',
                items: getVal('cfg-objects-items') || '',
            },
            wxnow: {
                enabled: getChk('cfg-wxnow-enabled'),
                file_path: getVal('cfg-wxnow-file') || '',
                ssid: parseInt(getVal('cfg-wxnow-ssid')) || 13,
                beacon_interval: (parseInt(getVal('cfg-wxnow-interval')) || 10) * 60,
                max_age_minutes: parseInt(getVal('cfg-wxnow-max-age')) || 15,
                include_position: getVal('cfg-wxnow-position') !== 'false',
                mode: getVal('cfg-wxnow-mode') || 'both',
                path: getVal('cfg-wxnow-path') || '',
                symbol_table: '/',
                symbol_code: '_',
            },
            alerts: collectAlertSettings(),
            weather: {
                enabled: getChk('cfg-wx-enabled'),
                location_code: getVal('cfg-wx-location'),
                current_provider: getVal('cfg-wx-current-provider') || 'open_meteo',
                wxnow_condition_fallback_enabled: getChk('cfg-wx-wxnow-conditions'),
                alert_provider: normalizeWeatherAlertProvider(getVal('cfg-wx-alert-provider') || 'auto'),
                weatherbit_api_key: getVal('cfg-wx-weatherbit-key') || '',
                weatherbit_poll_minutes: parseInt(getVal('cfg-wx-weatherbit-poll')) || 30,
                alert_range_miles: getVal('cfg-wx-range'),
                refresh_minutes: getVal('cfg-wx-refresh'),
                radar_enabled: getChk('cfg-wx-radar-enabled'),
                radar_provider: getVal('cfg-wx-radar-provider') || 'rainviewer',
                radar_custom_url: getVal('cfg-wx-radar-custom-url') || '',
                radar_custom_layer: getVal('cfg-wx-radar-custom-layer') || '',
                radar_custom_attribution: getVal('cfg-wx-radar-custom-attribution') || '',
                radar_custom_api_key: getVal('cfg-wx-radar-custom-key') || '',
                radar_opacity: parseFloat(getVal('cfg-wx-radar-opacity')) || 0.55,
                radar_animate: getChk('cfg-wx-radar-animate'),
                satellite_imagery_enabled: getChk('cfg-wx-satellite-enabled'),
                satellite_imagery_opacity: parseFloat(getVal('cfg-wx-satellite-opacity')) || 0.35,
                weather_info_banner_enabled: getChk('cfg-wx-info-banner-enabled'),
                weather_alert_discord_enabled: getChk('cfg-wx-alert-discord'),
                weather_alert_email_enabled: getChk('cfg-wx-alert-email'),
                weather_alert_sms_enabled: getChk('cfg-wx-alert-sms'),
                lightning_enabled: getChk('cfg-wx-lightning-enabled'),
                lightning_satellite: getVal('cfg-wx-lightning-satellite') || 'auto',
                lightning_history_minutes: parseInt(getVal('cfg-wx-lightning-history')) || 10,
                lightning_opacity: parseFloat(getVal('cfg-wx-lightning-opacity')) || 0.8,
                lightning_alert_enabled: getChk('cfg-wx-lightning-alert-enabled'),
                lightning_alert_radius_miles: parseFloat(getVal('cfg-wx-lightning-radius')) || 25,
                lightning_alert_cooldown_minutes: parseInt(getVal('cfg-wx-lightning-cooldown')) || 30,
                lightning_info_card_enabled: getChk('cfg-wx-lightning-card-enabled'),
                lightning_alert_discord_enabled: getChk('cfg-wx-lightning-alert-discord'),
                lightning_alert_email_enabled: getChk('cfg-wx-lightning-alert-email'),
                lightning_alert_sms_enabled: getChk('cfg-wx-lightning-alert-sms'),
                alert_overlay_enabled: getChk('cfg-wx-alert-overlay-enabled'),
                alert_overlay_range_miles: parseInt(getVal('cfg-wx-alert-overlay-range')) || 80,
                alert_overlay_groups: getCheckboxGroupValues('cfg-wx-alert-group'),
                alert_scope_mode: getVal('cfg-wx-alert-scope-mode') || 'point',
                alert_scope_zone: getVal('cfg-wx-alert-scope-zone'),
                elevated_alert_polling_enabled: getChk('cfg-wx-elevated-enabled'),
                elevated_alert_polling_seconds: parseInt(getVal('cfg-wx-elevated-seconds')) || 60,
                elevated_alert_cooldown_minutes: parseInt(getVal('cfg-wx-elevated-cooldown')) || 15,
                elevated_trigger_events: getElevatedTriggerEvents(),
                weather_alert_symbol_enabled: getChk('cfg-wx-alert-symbol'),
                space_weather_enabled: getChk('cfg-space-weather-enabled'),
                space_weather_alert_enabled: getChk('cfg-space-weather-alert-enabled'),
                space_weather_alert_min_kp: Number.isFinite(parseFloat(getVal('cfg-space-weather-min-kp'))) ? parseFloat(getVal('cfg-space-weather-min-kp')) : 5,
                space_weather_alert_cooldown_minutes: parseInt(getVal('cfg-space-weather-cooldown')) || 60,
                space_weather_alert_discord_enabled: getChk('cfg-space-weather-discord'),
                space_weather_alert_email_enabled: getChk('cfg-space-weather-email'),
                space_weather_alert_sms_enabled: getChk('cfg-space-weather-sms'),
            },
            propagation: {
                my_station_full_count: parseInt(getVal('cfg-prop-my-count')) || 10,
                my_station_full_dist_km: Math.round(window.displayToDist(parseFloat(getVal('cfg-prop-my-dist')) || 200)),
                regional_full_count: parseInt(getVal('cfg-prop-reg-count')) || 10,
                regional_full_dist_km: Math.round(window.displayToDist(parseFloat(getVal('cfg-prop-reg-dist')) || 200)),
                psk_reporter_enabled: getChk('cfg-prop-psk-enabled'),
                psk_reporter_window_minutes: parseInt(getVal('cfg-prop-psk-window')) || 30,
            },
            mqtt: {
                enabled: getChk('cfg-mqtt-enabled'),
                broker: getVal('cfg-mqtt-broker'),
                port: parseInt(getVal('cfg-mqtt-port')) || 1883,
                topic_prefix: getVal('cfg-mqtt-topic'),
                username: getVal('cfg-mqtt-user'),
                // Omitted secrets are preserved by the server on unrelated saves.
                ...(getVal('cfg-mqtt-pass') ? { password: getVal('cfg-mqtt-pass') } : {}),
                discovery_enabled: getChk('cfg-mqtt-discovery'),
                discovery_prefix: getVal('cfg-mqtt-discovery-prefix') || 'homeassistant',
                device_name: getVal('cfg-mqtt-device-name') || 'APRS PropView',
                device_id: getVal('cfg-mqtt-device-id') || 'aprs_propview',
                watched_callsigns: getVal('cfg-mqtt-watched-callsigns') || '',
            },
        };

        let transmitSaveApproved = false;
        try {
            transmitSaveApproved = await (window.pvConfirmTransmitSettingsSave?.(body) ?? true);
        } catch (error) {
            console.error('Could not complete the transmit-safety review:', error);
        }
        if (!transmitSaveApproved) {
            buttons.forEach((btn) => { btn.disabled = false; });
            return;
        }

        try {
            const resp = await fetch('/api/config/save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const result = await resp.json();
            const applicationRestartRequired = !!(
                result.applicationRestartRequired ?? result.needRestart
            );
            const browserRefreshRequired = !!result.browserRefreshRequired;
            const saveImpact = applicationRestartRequired
                ? 'application-restart'
                : (browserRefreshRequired ? 'browser-refresh' : 'live');

            if (statusEl) {
                statusEl.style.display = 'block';
                const cls = result.success
                    ? (saveImpact === 'live' ? 'success' : 'warning')
                    : 'error';
                statusEl.className = 'settings-status ' + cls;
                statusEl.textContent = result.message || (result.success ? 'Saved!' : 'Error saving.');
            }
            if (result.success) {
                const popupMessage = saveImpact === 'application-restart'
                    ? 'Saved - Application Restart Required'
                    : (saveImpact === 'browser-refresh'
                        ? 'Saved - Browser Refresh Required'
                        : 'Settings Saved - Applied Now');
                showSettingsSavedPopup(popupMessage);
                const savedPass = (body.aprs_is.passcode || '').trim();
                if (savedPass && savedPass !== '-1' && !savedPass.includes('*')) {
                    aprsIsPasscodeConfigured = true;
                }
                clearSettingsDirty();
                setTextById('settings-action-freshness', `Saved ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
                captureSettingsSnapshots();
                updateFirstRunChecklist();
                document.dispatchEvent(new CustomEvent('pvsettingssaved', { detail: { config: body } }));
                window.pvMap?.setVisualizationConfig?.(body.web || {});
                window.pvConfigPromise = null;
                serverConfig = { ...(serverConfig || {}), alerts: { ...body.alerts } };
                const delay = saveImpact === 'live' ? 5000 : 12000;
                setTimeout(() => {
                    if (!settingsDirty) statusEl.style.display = 'none';
                }, delay);
                window.pvWeather?.fetchWeather(true);
                window.pvWeather?.fetchLightning();
                window.pvMap?.setMapTileConfig(body.web);
                loadUpdateStatus(false);
            }
        } catch (e) {
            console.error('Failed to save settings:', e);
            if (statusEl) {
                statusEl.style.display = 'block';
                statusEl.className = 'settings-status error';
                statusEl.textContent = 'Network error saving configuration.';
                setTimeout(() => {
                    if (!settingsDirty) statusEl.style.display = 'none';
                }, 5000);
            }
        } finally {
            buttons.forEach((btn) => { btn.disabled = false; });
        }
    }

    function setVal(id, val) {
        const el = document.getElementById(id);
        if (el && val !== undefined && val !== null) el.value = val;
    }

    function setChk(id, val) {
        const el = document.getElementById(id);
        if (el) el.checked = !!val;
    }

    function getVal(id) {
        const el = document.getElementById(id);
        return el ? el.value : '';
    }

    function getChk(id) {
        const el = document.getElementById(id);
        return el ? el.checked : false;
    }

    function initClubDisplayControls() {
        document.getElementById('btn-launch-club-display')?.addEventListener('click', () => {
            const selected = document.querySelectorAll('input[name="cfg-club-display-scene"]:checked');
            if (!selected.length) {
                const fallback = document.querySelector('input[name="cfg-club-display-scene"][value="map"]');
                if (fallback) fallback.checked = true;
                markSettingsDirty('At least one club-display layout is required. Live Map was selected.', fallback);
            }
            window.open('/kiosk', 'propview-club-display');
        });
    }

    function initSettingsImportExport() {
        document.getElementById('btn-config-export')?.addEventListener('click', () => {
            window.location.href = '/api/config/export';
        });

        const fileInput = document.getElementById('cfg-config-import-file');
        document.getElementById('btn-config-import')?.addEventListener('click', () => {
            fileInput?.click();
        });
        fileInput?.addEventListener('change', async () => {
            const file = fileInput.files?.[0];
            if (!file) return;
            const statusEl = document.getElementById('settings-status');
            try {
                const content = await file.text();
                const resp = await fetch('/api/config/import', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content }),
                });
                const result = await resp.json();
                if (statusEl) {
                    statusEl.style.display = 'block';
                    statusEl.className = 'settings-status ' + (result.success ? 'warning' : 'error');
                    statusEl.textContent = result.message || (result.success ? 'Settings imported.' : 'Import failed.');
                }
                showSystemNotification(result.message || 'Settings import finished.', result.success ? 'warning' : 'error');
            } catch (e) {
                if (statusEl) {
                    statusEl.style.display = 'block';
                    statusEl.className = 'settings-status error';
                    statusEl.textContent = 'Settings import failed.';
                }
            } finally {
                fileInput.value = '';
            }
        });
    }

    function initPhgCalculator() {
        const modal = document.getElementById('phg-calculator-modal');
        const openBtn = document.getElementById('btn-phg-calculator');
        const closeBtn = document.getElementById('phg-calculator-close');
        const applyBtn = document.getElementById('btn-phg-apply');
        if (!modal || !openBtn) return;

        const update = () => {
            const result = document.getElementById('phg-calc-result');
            if (result) result.textContent = calculatePhg();
        };
        ['phg-calc-power', 'phg-calc-height', 'phg-calc-gain', 'phg-calc-direction'].forEach((id) => {
            document.getElementById(id)?.addEventListener('input', update);
            document.getElementById(id)?.addEventListener('change', update);
        });

        openBtn.addEventListener('click', () => {
            modal.style.display = 'flex';
            update();
        });
        closeBtn?.addEventListener('click', () => {
            modal.style.display = 'none';
        });
        modal.addEventListener('click', (e) => {
            if (e.target === modal) modal.style.display = 'none';
        });
        applyBtn?.addEventListener('click', () => {
            setVal('cfg-phg', calculatePhg());
            markSettingsDirty('PHG updated from calculator.');
            updateFirstRunChecklist();
            modal.style.display = 'none';
        });
    }

    function calculatePhg() {
        const watts = Math.max(0, parseFloat(getVal('phg-calc-power')) || 0);
        const height = Math.max(0, parseFloat(getVal('phg-calc-height')) || 0);
        const gain = Math.max(0, Math.min(9, Math.round(parseFloat(getVal('phg-calc-gain')) || 0)));
        const direction = Math.max(0, Math.min(8, parseInt(getVal('phg-calc-direction'), 10) || 0));
        const powerDigit = Math.max(0, Math.min(9, Math.round(Math.sqrt(watts))));
        let heightDigit = 0;
        for (let i = 0; i < PHG_HEIGHT_FEET.length; i += 1) {
            if (height >= PHG_HEIGHT_FEET[i]) heightDigit = i;
        }
        return `${powerDigit}${heightDigit}${gain}${direction}`;
    }

    function initBeaconPreviewControls() {
        document.getElementById('btn-beacon-preview')?.addEventListener('click', previewStationBeacon);
        document.getElementById('btn-beacon-transmit')?.addEventListener('click', transmitStationBeaconFromSettings);
        ['cfg-beacon-path', 'cfg-comment', 'cfg-phg', 'cfg-equipment', 'cfg-latitude', 'cfg-longitude'].forEach((id) => {
            document.getElementById(id)?.addEventListener('change', updateFirstRunChecklist);
            document.getElementById(id)?.addEventListener('input', updateFirstRunChecklist);
        });
    }

    function formatFeatureLabel(feature) {
        const labels = {
            station_beacon: 'Station',
            wxnow: 'WXnow',
            status: 'Status',
            mheard: 'MHeard',
            weather_alert: 'WX Alert',
            bulletin: 'Bulletin',
            object: 'Object',
        };
        return labels[feature] || feature || 'Transmit';
    }

    async function loadTransmitHistory() {
        await window.pvOperator.ready;
        if (!window.pvOperator.authenticated) return;
        const list = document.getElementById('transmit-history-list');
        if (!list) return;
        try {
            const resp = await fetch('/api/transmit/history');
            const data = await resp.json();
            const items = data.items || [];
            if (!items.length) {
                list.textContent = 'No transmitted packets yet.';
                updateFirstRunChecklist();
                return;
            }
            list.innerHTML = items.slice(0, 12).map((item) => {
                const timeLabel = item.timestamp
                    ? new Date(item.timestamp * 1000).toLocaleTimeString()
                    : '--';
                return `
                    <div class="transmit-history-item">
                        <div class="transmit-history-meta">
                            <span>${escapeHtml(formatFeatureLabel(item.feature))}</span>
                            <span>${escapeHtml(timeLabel)}</span>
                        </div>
                        <div class="transmit-history-info">${escapeHtml(item.info || item.message || '')}</div>
                    </div>
                `;
            }).join('');
            updateFirstRunChecklist();
        } catch (e) {
            list.textContent = 'History unavailable.';
        }
    }

    async function previewStationBeacon() {
        const preview = document.getElementById('cfg-beacon-preview');
        if (preview) preview.textContent = 'Building preview...';
        try {
            const mode = 'both';
            const resp = await fetch(`/api/beacon/preview?mode=${encodeURIComponent(mode)}`);
            const result = await resp.json();
            if (!resp.ok || !result.success) throw new Error(result.message || 'Preview failed.');
            const packet = result.rf_packet ? `RF: ${result.rf_packet}` : '';
            const altPacket = result.aprs_is_packet ? `\nAPRS-IS: ${result.aprs_is_packet}` : '';
            const symbolNote = result.symbol_override_reason ? `\nSymbol override: ${result.symbol_override_reason}` : '';
            if (preview) {
                preview.textContent = packet || altPacket ? `${packet}${altPacket}${symbolNote}` : (result.message || 'No packet available');
                preview.title = result.message || '';
            }
            showSystemNotification(result.message || 'Station beacon preview ready.', result.can_transmit ? 'info' : 'warning');
        } catch (e) {
            if (preview) preview.textContent = e.message || 'Preview failed';
        }
    }

    async function transmitStationBeaconFromSettings() {
        const preview = document.getElementById('cfg-beacon-preview');
        const button = document.getElementById('btn-beacon-transmit');
        if (button) button.disabled = true;
        if (preview) preview.textContent = 'Transmitting...';
        try {
            const mode = document.getElementById('manual-beacon-mode')?.value || 'both';
            const resp = await fetch('/api/beacon/transmit', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mode }),
            });
            const result = await resp.json();
            if (!resp.ok || !result.success) throw new Error(result.message || 'Beacon transmit failed.');
            if (preview) preview.textContent = result.message || 'Beacon transmitted.';
            showSystemNotification(result.message || 'Beacon transmitted.', 'success');
            await refreshSystemStatus();
            await loadTransmitHistory();
        } catch (e) {
            if (preview) preview.textContent = e.message || 'Transmit failed';
            showSystemNotification(e.message || 'Beacon transmit failed.', 'error');
        } finally {
            if (button) button.disabled = false;
        }
    }

    function initWxNowControls() {
        document.getElementById('btn-wxnow-browse')?.addEventListener('click', selectWxNowFile);
        document.getElementById('btn-wxnow-preview')?.addEventListener('click', previewWxNow);
        document.getElementById('btn-wxnow-test')?.addEventListener('click', transmitWxNowNow);
    }

    function initStatusDxControls() {
        document.getElementById('btn-status-preview')?.addEventListener('click', refreshStatusDxPreview);
        document.getElementById('btn-status-test')?.addEventListener('click', transmitStatusDxNow);
        ['cfg-status-window', 'cfg-status-max-length', 'cfg-status-source', 'cfg-status-dynamic-order', 'cfg-status-dynamic-messages'].forEach((id) => {
            document.getElementById(id)?.addEventListener('change', refreshStatusDxPreview);
            document.getElementById(id)?.addEventListener('input', refreshStatusDxPreview);
        });
    }

    function initScheduledPacketControls() {
        document.getElementById('btn-bulletins-preview')?.addEventListener('click', refreshScheduledControls);
        document.getElementById('btn-objects-preview')?.addEventListener('click', refreshScheduledControls);
        document.getElementById('btn-bulletins-test')?.addEventListener('click', () => transmitScheduledNow('bulletins'));
        document.getElementById('btn-objects-test')?.addEventListener('click', () => transmitScheduledNow('objects'));
    }

    async function refreshScheduledControls() {
        await window.pvOperator.ready;
        if (!window.pvOperator.authenticated) return;
        const bln = document.getElementById('cfg-bulletins-preview');
        const obj = document.getElementById('cfg-objects-preview');
        try {
            const resp = await fetch('/api/scheduled/preview');
            const data = await resp.json();
            if (bln) bln.textContent = (data.bulletins || []).join('\n') || 'No bulletins configured.';
            if (obj) obj.textContent = (data.objects || []).join('\n') || 'No APRS objects configured.';
        } catch (e) {
            if (bln) bln.textContent = 'Preview unavailable.';
            if (obj) obj.textContent = 'Preview unavailable.';
        }
    }
    window.pvRefreshScheduledControls = refreshScheduledControls;

    async function transmitScheduledNow(kind) {
        const isBulletin = kind === 'bulletins';
        const status = document.getElementById(isBulletin ? 'cfg-bulletins-preview' : 'cfg-objects-preview');
        const button = document.getElementById(isBulletin ? 'btn-bulletins-test' : 'btn-objects-test');
        if (button) button.disabled = true;
        if (status) status.textContent = 'Transmitting...';
        try {
            const resp = await fetch(isBulletin ? '/api/bulletins/transmit' : '/api/objects/transmit', { method: 'POST' });
            const result = await resp.json();
            if (status) status.textContent = result.message || 'Transmit complete.';
            await loadTransmitHistory();
            setTimeout(refreshScheduledControls, 1500);
        } catch (e) {
            if (status) status.textContent = 'Transmit failed.';
        } finally {
            if (button) button.disabled = false;
        }
    }

    function initAlertTestControls() {
        document.getElementById('btn-alerts-test')?.addEventListener('click', sendAlertTest);
        document.getElementById('btn-alerts-recommend')?.addEventListener('click', loadAlertRecommendations);
        document.getElementById('btn-alerts-apply-recommendations')?.addEventListener('click', applyAlertRecommendations);
        document.getElementById('btn-alerts-msg-test')?.addEventListener('click', sendMessageNotificationTest);
        document.getElementById('btn-mqtt-guide')?.addEventListener('click', () => {
            window.open('/static/mqtt-guide.html', '_blank', 'noopener');
        });
    }

    function recommendationDistance(km) {
        return window.formatDist(km, 0).replace('N/A', `0 ${window.distLabel()}`);
    }

    function renderAlertRecommendations(data) {
        const rec = data?.recommendations || {};
        const row = (label, item, formatter = (v) => v) => {
            if (!item) return '';
            const current = formatter(item.current);
            const suggested = formatter(item.suggested);
            const stats = item.stats || {};
            return `
                <div class="alert-rec-row">
                    <div class="alert-rec-title">${escapeHtml(label)}</div>
                    <div class="alert-rec-values">Current ${escapeHtml(current)} -> Suggested ${escapeHtml(suggested)}</div>
                    <div class="alert-rec-detail">Median ${escapeHtml(formatter(stats.median || 0))}, p90 ${escapeHtml(formatter(stats.p90 || 0))}, max ${escapeHtml(formatter(stats.max || 0))}. ${escapeHtml(item.reason || '')}</div>
                </div>
            `;
        };
        const cooldown = rec.cooldown_minutes
            ? `
                <div class="alert-rec-row">
                    <div class="alert-rec-title">Cooldown</div>
                    <div class="alert-rec-values">Current ${escapeHtml(rec.cooldown_minutes.current_minutes)} min -> Suggested ${escapeHtml(rec.cooldown_minutes.suggested_minutes)} min</div>
                    <div class="alert-rec-detail">${escapeHtml(rec.cooldown_minutes.reason || '')}</div>
                </div>
            `
            : '';
        return `
            <div class="alert-rec-summary">
                ${data.enough_data ? 'Recommendations from recent RF path history.' : 'Limited RF history found; suggestions keep current values where needed.'}
                Samples: ${escapeHtml(data.sample_count || 0)}, events: ${escapeHtml(data.event_count || 0)}.
            </div>
            ${row('Direct stations', rec.my_min_stations)}
            ${row('Direct max distance', rec.my_min_distance_km, recommendationDistance)}
            ${row('Regional stations', rec.regional_min_stations)}
            ${row('Regional max distance', rec.regional_min_distance_km, recommendationDistance)}
            ${cooldown}
        `;
    }

    async function loadAlertRecommendations() {
        const button = document.getElementById('btn-alerts-recommend');
        const applyBtn = document.getElementById('btn-alerts-apply-recommendations');
        const status = document.getElementById('cfg-alerts-recommendations');
        if (button) button.disabled = true;
        if (applyBtn) applyBtn.disabled = true;
        pendingAlertRecommendations = null;
        if (status) {
            status.textContent = 'Analyzing recent RF path history...';
            status.title = '';
        }
        try {
            const resp = await fetch('/api/alerts/recommendations?hours=24&sample_minutes=15');
            const result = await resp.json();
            if (!resp.ok || !result.success) throw new Error(result.message || 'Recommendation request failed.');
            pendingAlertRecommendations = result.recommendations || null;
            if (status) status.innerHTML = renderAlertRecommendations(result);
            if (applyBtn) applyBtn.disabled = !pendingAlertRecommendations;
        } catch (e) {
            console.error('Failed to load alert recommendations:', e);
            if (status) status.textContent = e.message || 'Could not analyze alert recommendations.';
            showSystemNotification('Could not analyze alert recommendations.', 'error');
        } finally {
            if (button) button.disabled = false;
        }
    }

    function applyAlertRecommendations() {
        const rec = pendingAlertRecommendations;
        if (!rec) return;
        if (rec.my_min_stations) setVal('cfg-alerts-my-min-stations', rec.my_min_stations.suggested);
        if (rec.my_min_distance_km) setVal('cfg-alerts-my-min-dist', Math.round(window.distToDisplay(rec.my_min_distance_km.suggested || 0)));
        if (rec.regional_min_stations) setVal('cfg-alerts-reg-min-stations', rec.regional_min_stations.suggested);
        if (rec.regional_min_distance_km) setVal('cfg-alerts-reg-min-dist', Math.round(window.distToDisplay(rec.regional_min_distance_km.suggested || 0)));
        if (rec.cooldown_minutes) setVal('cfg-alerts-cooldown', rec.cooldown_minutes.suggested_minutes);
        markSettingsDirty('Alert helper suggestions applied. Save Configuration to keep them.');
        showSystemNotification('Alert tuning suggestions applied. Save Configuration to keep them.', 'info');
    }

    function formatChannelResults(result, fallback) {
        const details = (result.results || [])
            .map((item) => `${item.channel}: ${item.ok ? 'sent' : item.message}`)
            .join(' | ');
        return result.success
            ? (details || fallback)
            : (details || result.message || fallback);
    }

    async function sendAlertTest() {
        const button = document.getElementById('btn-alerts-test');
        const status = document.getElementById('cfg-alerts-test-status');
        if (button) button.disabled = true;
        if (status) {
            status.textContent = 'Sending test alert...';
            status.title = '';
        }

        try {
            const resp = await fetch('/api/alerts/test', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ alerts: collectAlertSettings() }),
            });
            const result = await resp.json();
            if (status) {
                status.textContent = formatChannelResults(result, 'Test alert sent.');
                status.title = result.message || '';
            }
            showSystemNotification(result.message || (result.success ? 'Test alert sent.' : 'Test alert failed.'), result.success ? 'info' : 'error');
        } catch (e) {
            console.error('Failed to send test alert:', e);
            if (status) status.textContent = 'Network error sending test alert.';
            showSystemNotification('Network error sending test alert.', 'error');
        } finally {
            if (button) button.disabled = false;
        }
    }

    async function sendMessageNotificationTest() {
        const button = document.getElementById('btn-alerts-msg-test');
        const status = document.getElementById('cfg-alerts-msg-test-status');
        if (button) button.disabled = true;
        if (status) {
            status.textContent = 'Sending test message notification...';
            status.title = '';
        }

        try {
            const resp = await fetch('/api/messages/test-notification', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ alerts: collectAlertSettings() }),
            });
            const result = await resp.json();
            if (status) {
                status.textContent = formatChannelResults(result, 'Test message notification sent.');
                status.title = result.message || '';
            }
            const audioResult = await window.pvAlertAudio?.play('message_received');
            if (audioResult?.ok && status) {
                status.textContent = `${status.textContent} | Audio played.`;
            } else if (audioResult && !audioResult.ok && getVal('cfg-alerts-audio-value-message_received') && status) {
                status.textContent = `${status.textContent} | Audio failed: ${audioResult.message}`;
            }
            showSystemNotification(
                result.message || (result.success ? 'Test message notification sent.' : 'Test message notification failed.'),
                result.success ? 'info' : 'error'
            );
        } catch (e) {
            console.error('Failed to send test message notification:', e);
            if (status) status.textContent = 'Network error sending test message notification.';
            showSystemNotification('Network error sending test message notification.', 'error');
        } finally {
            if (button) button.disabled = false;
        }
    }

    async function refreshStatusDxPreview() {
        await window.pvOperator.ready;
        if (!window.pvOperator.authenticated) return;
        const preview = document.getElementById('cfg-status-preview');
        const alertPreview = document.getElementById('cfg-status-alert-preview');
        if (!preview) return;
        try {
            const resp = await fetch('/api/status-dx/preview');
            const data = await resp.json();
            const text = data.text || data.preview_text || data.last_text || 'No RF stations heard';
            preview.textContent = `>${text}`;
            if (data.last_error) preview.title = data.last_error;
            const alertText = data.weather_alert_preview?.text || data.weather_alert_preview?.message || 'No active alert preview';
            if (alertPreview) {
                alertPreview.textContent = data.weather_alert_preview?.text ? `>${alertText}` : alertText;
                alertPreview.title = data.weather_alert_preview?.message || '';
            }
        } catch (e) {
            preview.textContent = 'Preview unavailable';
            if (alertPreview) alertPreview.textContent = 'Preview unavailable';
        }
    }

    async function transmitStatusDxNow() {
        const preview = document.getElementById('cfg-status-preview');
        const button = document.getElementById('btn-status-test');
        if (button) button.disabled = true;
        if (preview) preview.textContent = 'Transmitting...';
        try {
            const resp = await fetch('/api/status-dx/transmit', { method: 'POST' });
            const result = await resp.json();
            if (preview) {
                preview.textContent = result.text ? `>${result.text}` : (result.message || 'Transmit failed');
                preview.title = result.message || '';
            }
            await loadTransmitHistory();
        } catch (e) {
            console.error('Failed to transmit Status/DX packet:', e);
            if (preview) preview.textContent = 'Transmit failed';
        } finally {
            if (button) button.disabled = false;
            setTimeout(refreshStatusDxPreview, 2500);
        }
    }

    async function previewWxNow() {
        const preview = document.getElementById('cfg-wxnow-preview');
        if (preview) preview.textContent = 'Building preview...';
        try {
            const resp = await fetch('/api/wxnow/preview');
            const result = await resp.json();
            if (!resp.ok || !result.success) throw new Error(result.message || 'Preview failed.');
            const lines = [];
            const pathPart = result.path ? `,${result.path}` : '';
            if (result.position_info) lines.push(`${result.station}>APPRPV${pathPart}:${result.position_info}`);
            lines.push(`${result.station}>APPRPV${pathPart}:${result.info}`);
            if (preview) {
                preview.textContent = lines.join('\n');
                preview.title = result.unchanged ? 'WXnow.txt is unchanged since the last transmit.' : '';
            }
            showSystemNotification('WXnow preview ready.', 'info');
        } catch (e) {
            if (preview) preview.textContent = e.message || 'Preview failed';
        }
    }

    async function selectWxNowFile() {
        const status = document.getElementById('cfg-wxnow-status');
        if (status) status.textContent = 'Opening file picker...';
        try {
            const resp = await fetch('/api/wxnow/select-file', { method: 'POST' });
            const result = await resp.json();
            if (result.success && result.file_path) {
                setVal('cfg-wxnow-file', result.file_path);
                markSettingsDirty();
                if (status) status.textContent = 'Selected';
            } else if (status) {
                status.textContent = result.message || 'No file selected';
            }
        } catch (e) {
            console.error('Failed to select WXnow file:', e);
            if (status) status.textContent = 'File picker failed';
        }
    }

    async function refreshWxNowStatus() {
        await window.pvOperator.ready;
        if (!window.pvOperator.authenticated) return;
        const status = document.getElementById('cfg-wxnow-status');
        if (!status) return;
        try {
            const resp = await fetch('/api/wxnow/status');
            const data = await resp.json();
            if (!data.configured) {
                status.textContent = 'No file selected';
            } else if (!data.file_exists) {
                status.textContent = 'File not found';
            } else if (data.stale) {
                const mins = Math.floor((data.age_seconds || 0) / 60);
                status.textContent = `Stale (${mins} min old)`;
            } else {
                const mins = Math.floor((data.age_seconds || 0) / 60);
                status.textContent = data.enabled ? `Ready (${mins} min old)` : `Disabled (${mins} min old)`;
            }
        } catch (e) {
            status.textContent = 'Status unavailable';
        }
    }

    async function transmitWxNowNow() {
        const status = document.getElementById('cfg-wxnow-status');
        const button = document.getElementById('btn-wxnow-test');
        if (button) button.disabled = true;
        if (status) status.textContent = 'Transmitting...';
        try {
            const resp = await fetch('/api/wxnow/transmit', { method: 'POST' });
            const result = await resp.json();
            if (status) status.textContent = result.message || (result.success ? 'Transmitted' : 'Transmit failed');
            await loadTransmitHistory();
        } catch (e) {
            console.error('Failed to transmit WXnow packet:', e);
            if (status) status.textContent = 'Transmit failed';
        } finally {
            if (button) button.disabled = false;
            setTimeout(refreshWxNowStatus, 2500);
        }
    }

    function setCheckboxGroupValues(name, values) {
        const useAll = values == null;
        const wanted = new Set((values || []).map(String));
        document.querySelectorAll(`input[name="${name}"]`).forEach((el) => {
            el.checked = useAll ? true : wanted.has(el.value);
        });
    }

    function getCheckboxGroupValues(name) {
        return Array.from(document.querySelectorAll(`input[name="${name}"]:checked`))
            .map((el) => el.value);
    }

    function initWeatherSettingsUi() {
        document.getElementById('cfg-wx-radar-opacity')?.addEventListener('input', updateWeatherOverlayOpacityLabel);
        document.getElementById('cfg-wx-satellite-opacity')?.addEventListener('input', updateWeatherOverlayOpacityLabel);
        document.getElementById('cfg-wx-radar-provider')?.addEventListener('change', updateRadarProviderUi);
        document.getElementById('cfg-wx-alert-provider')?.addEventListener('change', updateWeatherProviderUi);
        document.querySelectorAll('input[name="cfg-wx-alert-group"]').forEach((el) => {
            el.addEventListener('change', updateWeatherAlertGroupSummary);
        });
        document.querySelectorAll('input[name="cfg-wx-elevated-event"]').forEach((el) => {
            el.addEventListener('change', updateElevatedTriggerSummary);
        });
        document.getElementById('cfg-wx-elevated-events-custom')?.addEventListener('input', updateElevatedTriggerSummary);
        document.getElementById('cfg-wx-alert-scope-mode')?.addEventListener('change', updateWeatherAlertScopePreview);
        document.getElementById('cfg-wx-alert-scope-zone')?.addEventListener('input', updateWeatherAlertScopePreview);
        document.getElementById('cfg-wx-range')?.addEventListener('input', updateWeatherAlertScopePreview);
        document.getElementById('btn-wx-resolve-scope')?.addEventListener('click', resolveWeatherAlertScope);
        updateWeatherOverlayOpacityLabel();
        updateWeatherAlertGroupSummary();
        updateElevatedTriggerSummary();
        updateRadarProviderUi();
        updateWeatherProviderUi();
        updateWeatherAlertScopePreview();
    }

    function updateRadarProviderUi() {
        const provider = getVal('cfg-wx-radar-provider') || 'rainviewer';
        const isCustom = provider === 'custom_xyz' || provider === 'custom_wms';
        document.querySelectorAll('.wx-radar-custom').forEach((el) => {
            const isLayer = el.classList.contains('wx-radar-custom-layer');
            const shouldShow = isCustom && (!isLayer || provider === 'custom_wms');
            el.classList.toggle('visible', shouldShow);
        });
        const animate = document.getElementById('cfg-wx-radar-animate');
        if (animate) animate.disabled = provider !== 'rainviewer';
    }

    function updateWeatherProviderUi() {
        const provider = normalizeWeatherAlertProvider(getVal('cfg-wx-alert-provider') || 'auto');
        setVal('cfg-wx-alert-provider', provider);
        document.querySelectorAll('.wx-provider-key').forEach((el) => {
            el.style.display = el.classList.contains(`wx-provider-${provider}`) ? 'flex' : 'none';
        });

        const note = document.getElementById('cfg-wx-provider-note');
        if (!note) return;
        const notes = {
            auto: 'Auto uses NWS official alerts for US locations and Open-Meteo risk indicators elsewhere. Open-Meteo risk is not an official government warning feed.',
            weatherbit: 'Weatherbit requires your API key. The free tier is limited, so polling defaults to 30 minutes to stay under about 50 requests per day.',
            disabled: 'Weather alerts are disabled. Current conditions and radar can still run if weather and radar are enabled.',
        };
        note.textContent = notes[provider] || notes.auto;
    }
    window.pvUpdateWeatherProviderUi = updateWeatherProviderUi;

    function normalizeWeatherAlertProvider(provider) {
        if (provider === 'nws' || provider === 'open_meteo_risk') return 'auto';
        return ['auto', 'weatherbit', 'disabled'].includes(provider) ? provider : 'auto';
    }

    function updateWeatherOverlayOpacityLabel() {
        [
            ['cfg-wx-radar-opacity', 'cfg-wx-radar-opacity-value'],
            ['cfg-wx-satellite-opacity', 'cfg-wx-satellite-opacity-value'],
        ].forEach(([inputId, labelId]) => {
            const input = document.getElementById(inputId);
            const label = document.getElementById(labelId);
            if (input && label) label.textContent = `${Math.round((parseFloat(input.value) || 0) * 100)}%`;
        });
    }

    function updateWeatherAlertGroupSummary() {
        const label = document.getElementById('cfg-wx-alert-groups-summary');
        const boxes = Array.from(document.querySelectorAll('input[name="cfg-wx-alert-group"]'));
        if (!label || !boxes.length) return;
        const checked = boxes.filter((el) => el.checked);
        if (checked.length === boxes.length) {
            label.textContent = 'All alert types';
        } else if (!checked.length) {
            label.textContent = 'No alert types';
        } else {
            label.textContent = `${checked.length} selected`;
        }
    }

    function updateWeatherAlertScopePreview(resolved) {
        const mode = getVal('cfg-wx-alert-scope-mode') || 'point';
        const zone = (getVal('cfg-wx-alert-scope-zone') || '').trim().toUpperCase();
        const label = document.getElementById('cfg-wx-alert-scope-resolved');
        if (!label) return;
        if (resolved) {
            const parts = [resolved.county, resolved.forecast_zone].filter(Boolean);
            label.textContent = parts.length ? parts.join(' • ') : 'Resolved';
            return;
        }
        if (mode === 'county_zone') {
            label.textContent = zone ? `Using ${zone}` : 'Enter or auto-fill a county/zone UGC';
        } else if (mode === 'radius') {
            const miles = parseInt(getVal('cfg-wx-range')) || 40;
            label.textContent = `Alerts within ${miles} miles`;
        } else {
            label.textContent = 'Point-based alerts';
        }
    }

    async function resolveWeatherAlertScope() {
        const code = (getVal('cfg-wx-location') || '').trim();
        const status = document.getElementById('cfg-wx-alert-scope-resolved');
        if (!code) {
            if (status) status.textContent = 'Enter a weather location first';
            return;
        }
        if (status) status.textContent = 'Resolving county/zone...';
        try {
            const resp = await fetch('/api/weather/resolve-alert-scope', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code }),
            });
            const data = await resp.json();
            if (data.success && data.scope) {
                const zone = data.scope.county || data.scope.forecast_zone || '';
                setVal('cfg-wx-alert-scope-zone', zone);
                if (getVal('cfg-wx-alert-scope-mode') !== 'county_zone') {
                    setVal('cfg-wx-alert-scope-mode', 'county_zone');
                }
                updateWeatherAlertScopePreview(data.scope);
            } else if (status) {
                status.textContent = data.message || 'Could not resolve county/zone';
            }
        } catch (e) {
            console.error('Failed to resolve weather alert scope:', e);
            if (status) status.textContent = 'Network error';
        }
    }

    function parseCsvList(value) {
        return String(value || '')
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean);
    }

    // ── APRS-IS filter helpers ──────────────────────────────────

    /**
     * Parse a stored filter string like "r/35/-80/160 b/CALL" into
     * the range-miles field and extra-filters field.
     * APRS-IS range filters: r/lat/lon/range_km or m/range_km
     */
    function parseFilterIntoFields(filterStr) {
        const rangeEl = document.getElementById('cfg-is-range-miles');
        const extraEl = document.getElementById('cfg-is-extra-filters');
        const modeEl = document.getElementById('cfg-is-range-mode');
        if (!rangeEl || !extraEl) return;

        // Match r/lat/lon/km and m/km patterns.
        const rMatch = filterStr.match(/r\/([\-\d.]+)\/([\-\d.]+)\/([\d.]+)/);
        const mMatch = filterStr.match(/m\/([\d.]+)/);
        const parts = filterStr.split(/\s+/).filter(Boolean);

        if (rMatch) {
            const rangeKm = parseFloat(rMatch[3]);
            const rangeMiles = Math.round(rangeKm / 1.60934);
            rangeEl.value = rangeMiles;
            if (modeEl) modeEl.value = 'fixed';
            const extras = parts.filter(p => !p.startsWith('r/')).join(' ');
            extraEl.value = extras;
        } else if (mMatch) {
            const rangeKm = parseFloat(mMatch[1]);
            const rangeMiles = Math.round(rangeKm / 1.60934);
            rangeEl.value = rangeMiles;
            if (modeEl) modeEl.value = 'moving';
            const extras = parts.filter(p => !p.startsWith('m/')).join(' ');
            extraEl.value = extras;
        } else {
            rangeEl.value = '';
            if (modeEl) modeEl.value = 'fixed';
            extraEl.value = filterStr;
        }
        updateFilterPreview();
    }

    function setElevatedTriggerEvents(events) {
        const selected = new Set((events || []).map(String));
        document.querySelectorAll('input[name="cfg-wx-elevated-event"]').forEach((el) => {
            el.checked = selected.has(el.value);
        });
        const custom = (events || [])
            .filter((event) => !ELEVATED_EVENT_CHOICES.includes(event))
            .join(', ');
        setVal('cfg-wx-elevated-events-custom', custom);
    }

    function getElevatedTriggerEvents() {
        const selected = Array.from(document.querySelectorAll('input[name="cfg-wx-elevated-event"]:checked'))
            .map((el) => el.value);
        return [...selected, ...parseCsvList(getVal('cfg-wx-elevated-events-custom'))];
    }

    function updateElevatedTriggerSummary() {
        const label = document.getElementById('cfg-wx-elevated-events-summary');
        if (!label) return;
        const count = getElevatedTriggerEvents().length;
        label.textContent = count ? `${count} selected` : 'No trigger events';
    }

    /**
     * Build the combined APRS-IS filter string from range mode, range miles, and extras.
     */
    function buildFilterString() {
        const miles = parseFloat(getVal('cfg-is-range-miles'));
        const mode = getVal('cfg-is-range-mode') || 'fixed';
        const lat = parseFloat(getVal('cfg-latitude'));
        const lng = parseFloat(getVal('cfg-longitude'));
        const extras = getVal('cfg-is-extra-filters').trim();

        let parts = [];

        if (miles > 0) {
            const rangeKm = Math.max(1, Math.round(miles * 1.60934));
            if (mode === 'moving') {
                parts.push(`m/${rangeKm}`);
            } else if (!isNaN(lat) && !isNaN(lng) && (lat !== 0 || lng !== 0)) {
                parts.push(`r/${formatFilterCoord(lat)}/${formatFilterCoord(lng)}/${rangeKm}`);
            }
        }

        if (extras) {
            parts.push(extras);
        }

        return parts.join(' ');
    }

    function formatFilterCoord(value) {
        return Number(value).toFixed(4).replace(/\.?0+$/, '');
    }

    /**
     * Update the preview spans showing the generated filter.
     */
    function updateFilterPreview() {
        const combined = buildFilterString();

        const miles = parseFloat(getVal('cfg-is-range-miles'));
        const mode = getVal('cfg-is-range-mode') || 'fixed';
        const lat = parseFloat(getVal('cfg-latitude'));
        const lng = parseFloat(getVal('cfg-longitude'));

        const rangePreview = document.getElementById('cfg-is-range-preview');
        const combinedPreview = document.getElementById('cfg-is-filter-combined');

        if (rangePreview) {
            if (miles > 0 && mode === 'moving') {
                const rangeKm = Math.max(1, Math.round(miles * 1.60934));
                rangePreview.textContent = `m/${rangeKm}`;
                rangePreview.title = `${miles} mi = ${rangeKm} km centered on this logged-in station's last known APRS-IS position`;
            } else if (miles > 0 && !isNaN(lat) && !isNaN(lng) && (lat !== 0 || lng !== 0)) {
                const rangeKm = Math.max(1, Math.round(miles * 1.60934));
                rangePreview.textContent = `r/${formatFilterCoord(lat)}/${formatFilterCoord(lng)}/${rangeKm}`;
                rangePreview.title = `${miles} mi = ${rangeKm} km around ${formatFilterCoord(lat)}, ${formatFilterCoord(lng)}`;
            } else if (miles > 0) {
                rangePreview.textContent = 'Set lat/lon first';
                rangePreview.title = '';
            } else {
                rangePreview.textContent = '\u2014';
                rangePreview.title = '';
            }
        }

        if (combinedPreview) {
            combinedPreview.textContent = combined || '\u2014';
            combinedPreview.title = combined;
        }

        // Also update hidden field
        setVal('cfg-is-filter', combined);
        updateFirstRunChecklist();
    }

    // Live-update preview when any relevant field changes
    ['cfg-is-range-mode', 'cfg-is-range-miles', 'cfg-is-extra-filters', 'cfg-latitude', 'cfg-longitude'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', updateFilterPreview);
        document.getElementById(id)?.addEventListener('change', updateFilterPreview);
    });

    // ── Init settings ──────────────────────────────────────────

    // Load settings when settings tab is clicked
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.dataset.tab === 'tab-settings') {
                loadSettings();
            }
            if (btn.dataset.tab === 'tab-analytics') {
                window.pvAnalytics.loadAllData();
            }
            if (btn.dataset.tab === 'tab-messages') {
                window.pvMessages.loadMessages();
            }
            if (btn.dataset.tab === 'tab-about') {
                loadAboutInfo();
            }
        });
    });

    // Save button
    document.querySelectorAll('.btn-save-settings').forEach((btn) => {
        btn.addEventListener('click', saveSettings);
    });
    document.getElementById('btn-close-settings')?.addEventListener('click', closeSettingsPane);
    document.getElementById('btn-close-messages')?.addEventListener('click', closeMessagesPane);

    // Live font preview when changed in settings
    document.getElementById('cfg-web-font')?.addEventListener('change', (e) => {
        applyFont(e.target.value || '');
    });
    [
        'cfg-visual-propagation-aura',
        'cfg-visual-path-reveal',
        'cfg-visual-map-harmony',
        'cfg-visual-condition-backdrop',
        'cfg-visual-home-marker',
        'cfg-visual-watched-path-flow',
        'cfg-visual-activity-moments',
    ].forEach((id) => {
        document.getElementById(id)?.addEventListener('change', () => {
            window.pvMap?.setVisualizationConfig?.({
                visual_propagation_aura: getChk('cfg-visual-propagation-aura'),
                visual_path_reveal: getChk('cfg-visual-path-reveal'),
                visual_map_harmony: getChk('cfg-visual-map-harmony'),
                visual_condition_backdrop: getChk('cfg-visual-condition-backdrop'),
                visual_home_marker: getChk('cfg-visual-home-marker'),
                visual_watched_path_flow: getChk('cfg-visual-watched-path-flow'),
                visual_activity_moments: getChk('cfg-visual-activity-moments'),
                visual_packet_animation: getVal('cfg-visual-packet-animation') || 'basic',
            });
        });
    });
    document.getElementById('cfg-visual-packet-animation')?.addEventListener('change', () => {
        window.pvMap?.setVisualizationConfig?.({
            visual_propagation_aura: getChk('cfg-visual-propagation-aura'),
            visual_path_reveal: getChk('cfg-visual-path-reveal'),
            visual_map_harmony: getChk('cfg-visual-map-harmony'),
            visual_condition_backdrop: getChk('cfg-visual-condition-backdrop'),
            visual_home_marker: getChk('cfg-visual-home-marker'),
            visual_watched_path_flow: getChk('cfg-visual-watched-path-flow'),
            visual_activity_moments: getChk('cfg-visual-activity-moments'),
            visual_packet_animation: getVal('cfg-visual-packet-animation') || 'basic',
        });
    });

    // Clear packets button
    document.getElementById('btn-clear-packets')?.addEventListener('click', () => {
        window.pvStations.clearPackets();
    });

    // Help modal
    document.getElementById('btn-settings-help')?.addEventListener('click', () => {
        document.getElementById('help-modal').style.display = 'flex';
    });
    document.getElementById('btn-open-help')?.addEventListener('click', () => {
        document.getElementById('help-modal').style.display = 'flex';
    });
    document.getElementById('help-modal-close')?.addEventListener('click', () => {
        document.getElementById('help-modal').style.display = 'none';
    });
    document.getElementById('help-modal')?.addEventListener('click', (e) => {
        if (e.target.id === 'help-modal') e.target.style.display = 'none';
    });

})();
