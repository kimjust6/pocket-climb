(function () {
    const { createApp, ref, computed, onMounted, onUnmounted } = Vue;

    let rawData = {};
    try {
        const dataEl = document.getElementById('homepage-directory-data');
        if (dataEl && dataEl.textContent) {
            rawData = JSON.parse(dataEl.textContent);
        }
    } catch (err) {
        console.warn('Failed to parse homepage directory data:', err);
    }

    const app = createApp({
        setup() {
            const allInternational = ref(rawData.allInternational || []);
            const allUsa = ref(rawData.allUsa || null);
            const matchingCrags = ref(rawData.matchingSubAreas || []);
            const matchingClimbs = ref(rawData.matchingClimbs || []);
            const quickNavLinks = ref(rawData.quickNavLinks || []);
            const stats = ref(rawData.stats || {});
            const activeTab = ref('all'); // 'all' | 'climbs' | 'crags' | 'locations'
            const isSearching = ref(false);

            let searchDebounceTimer = null;
            let currentSearchAbort = null;

            // Read initial country from URL search params or embedded data
            let initialCountry = 'ALL';
            try {
                const urlParams = new URLSearchParams(window.location.search);
                const qCountry = urlParams.get('country');
                if (qCountry) {
                    initialCountry = qCountry.toUpperCase();
                } else if (rawData.initialCountry) {
                    initialCountry = rawData.initialCountry.toUpperCase();
                }
            } catch (_) {
                initialCountry = rawData.initialCountry || 'ALL';
            }

            const countryFilter = ref(initialCountry);

            let initialQuery = '';
            try {
                const urlParams = new URLSearchParams(window.location.search);
                initialQuery = urlParams.get('query') || rawData.initialQuery || '';
            } catch (_) {
                initialQuery = rawData.initialQuery || '';
            }
            const searchQuery = ref(initialQuery);

            function updateUrl(replace = false) {
                const queryObj = {};
                if (countryFilter.value && countryFilter.value !== 'ALL') {
                    queryObj.country = countryFilter.value;
                }
                const q = (searchQuery.value || '').trim();
                if (q) {
                    queryObj.query = q;
                }
                const params = new URLSearchParams(queryObj);
                const qs = params.toString();
                const newUrl = qs ? `/?${qs}` : '/';

                try {
                    const state = { country: countryFilter.value, query: q };
                    if (replace) {
                        window.history.replaceState(state, '', newUrl);
                    } else {
                        window.history.pushState(state, '', newUrl);
                    }
                } catch (_) {}
            }

            async function fetchSearchResults(query, country) {
                const q = (query || '').trim();
                if (!q) {
                    if (currentSearchAbort) {
                        currentSearchAbort.abort();
                        currentSearchAbort = null;
                    }
                    matchingCrags.value = [];
                    matchingClimbs.value = [];
                    isSearching.value = false;
                    return;
                }

                if (currentSearchAbort) {
                    currentSearchAbort.abort();
                }
                const controller = new AbortController();
                currentSearchAbort = controller;

                isSearching.value = true;
                try {
                    const c = (country || 'ALL').toUpperCase();
                    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&country=${encodeURIComponent(c)}`, {
                        signal: controller.signal
                    });
                    if (res.ok && currentSearchAbort === controller) {
                        const data = await res.json();
                        matchingCrags.value = data.crags || [];
                        matchingClimbs.value = data.climbs || [];
                    }
                } catch (err) {
                    if (err.name !== 'AbortError') {
                        console.warn('Search request failed:', err);
                    }
                } finally {
                    if (currentSearchAbort === controller) {
                        isSearching.value = false;
                        currentSearchAbort = null;
                    }
                }
            }

            function onSearchInput() {
                clearTimeout(searchDebounceTimer);
                updateUrl(true);
                const q = (searchQuery.value || '').trim();
                if (!q) {
                    if (currentSearchAbort) {
                        currentSearchAbort.abort();
                        currentSearchAbort = null;
                    }
                    isSearching.value = false;
                    matchingCrags.value = [];
                    matchingClimbs.value = [];
                    return;
                }
                searchDebounceTimer = setTimeout(() => {
                    fetchSearchResults(q, countryFilter.value);
                }, 250);
            }

            function handleSearch() {
                clearTimeout(searchDebounceTimer);
                updateUrl();
                const q = (searchQuery.value || '').trim();
                if (q) {
                    fetchSearchResults(q, countryFilter.value);
                } else {
                    matchingCrags.value = [];
                    matchingClimbs.value = [];
                }
            }

            function selectCountry(code) {
                const normalized = (code || 'ALL').toUpperCase();
                if (countryFilter.value === normalized) return;
                countryFilter.value = normalized;
                updateUrl();
                const q = (searchQuery.value || '').trim();
                if (q) {
                    fetchSearchResults(q, normalized);
                }
            }

            function clearSearch() {
                searchQuery.value = '';
                matchingCrags.value = [];
                matchingClimbs.value = [];
                activeTab.value = 'all';
                updateUrl();
            }

            function resetFilters() {
                countryFilter.value = 'ALL';
                searchQuery.value = '';
                matchingCrags.value = [];
                matchingClimbs.value = [];
                activeTab.value = 'all';
                updateUrl();
            }

            // Listen to browser Back/Forward navigation
            function handlePopState() {
                try {
                    const params = new URLSearchParams(window.location.search);
                    const c = params.get('country') || 'ALL';
                    const q = params.get('query') || '';
                    countryFilter.value = c.toUpperCase();
                    searchQuery.value = q;
                    if (q.trim()) {
                        fetchSearchResults(q, c);
                    } else {
                        if (currentSearchAbort) {
                            currentSearchAbort.abort();
                            currentSearchAbort = null;
                        }
                        isSearching.value = false;
                        matchingCrags.value = [];
                        matchingClimbs.value = [];
                    }
                } catch (_) {}
            }

            // Filtered international countries for the bottom component
            const displayedInternational = computed(() => {
                const cf = countryFilter.value;
                if (cf === 'USA') return [];

                const q = (searchQuery.value || '').toLowerCase().trim();

                return allInternational.value
                    .map(country => {
                        const filteredLocations = q
                            ? (country.locations || []).filter(loc =>
                                loc.name.toLowerCase().includes(q) || country.name.toLowerCase().includes(q)
                              )
                            : (country.locations || []);
                        return {
                            ...country,
                            locations: filteredLocations
                        };
                    })
                    .filter(country => {
                        if (cf && cf !== 'ALL' && cf !== 'INTL') {
                            const sc = (country.shortCode || '').toUpperCase();
                            const uid = (country.uuid || country.id || '').toUpperCase();
                            const name = (country.name || '').toUpperCase();
                            if (sc !== cf && uid !== cf && name !== cf) return false;
                        }
                        if (!q) return true;
                        if (country.name.toLowerCase().includes(q) || (country.shortCode && country.shortCode.toLowerCase().includes(q))) {
                            return true;
                        }
                        return (country.locations && country.locations.length > 0);
                    });
            });

            // Filtered USA states & destinations for the bottom component
            const displayedUsa = computed(() => {
                const cf = countryFilter.value;
                if (cf && cf !== 'ALL' && cf !== 'USA') {
                    return null;
                }
                if (!allUsa.value) return null;

                const q = (searchQuery.value || '').toLowerCase().trim();
                const rawStates = allUsa.value.states || [];

                const filteredStates = rawStates
                    .map(state => {
                        const filteredDests = q
                            ? (state.destinations || []).filter(dest =>
                                dest.name.toLowerCase().includes(q) || state.name.toLowerCase().includes(q)
                              )
                            : (state.destinations || []);
                        return {
                            ...state,
                            destinations: filteredDests
                        };
                    })
                    .filter(state => {
                        if (!q) return true;
                        if (state.name.toLowerCase().includes(q) || (state.shortCode && state.shortCode.toLowerCase().includes(q))) {
                            return true;
                        }
                        return (state.destinations && state.destinations.length > 0);
                    });

                if (filteredStates.length === 0 && q) {
                    return null;
                }

                return {
                    ...allUsa.value,
                    states: filteredStates
                };
            });

            const locationResultsCount = computed(() => {
                let count = 0;
                if (displayedInternational.value) {
                    displayedInternational.value.forEach(c => {
                        count += 1 + (c.locations ? c.locations.length : 0);
                    });
                }
                if (displayedUsa.value && displayedUsa.value.states) {
                    displayedUsa.value.states.forEach(s => {
                        count += 1 + (s.destinations ? s.destinations.length : 0);
                    });
                }
                return count;
            });

            const totalResultsCount = computed(() => {
                return locationResultsCount.value + matchingCrags.value.length + matchingClimbs.value.length;
            });

            const hasResults = computed(() => {
                const q = (searchQuery.value || '').trim();
                if (!q) {
                    const hasIntl = displayedInternational.value && displayedInternational.value.length > 0;
                    const hasUs = displayedUsa.value && displayedUsa.value.states && displayedUsa.value.states.length > 0;
                    return hasIntl || hasUs;
                }
                return totalResultsCount.value > 0;
            });

            onMounted(() => {
                window.addEventListener('popstate', handlePopState);
                if (initialQuery.trim() && matchingCrags.value.length === 0 && matchingClimbs.value.length === 0) {
                    fetchSearchResults(initialQuery, countryFilter.value);
                }
            });

            onUnmounted(() => {
                window.removeEventListener('popstate', handlePopState);
                clearTimeout(searchDebounceTimer);
                if (currentSearchAbort) {
                    currentSearchAbort.abort();
                    currentSearchAbort = null;
                }
            });

            return {
                countryFilter,
                searchQuery,
                quickNavLinks,
                stats,
                activeTab,
                isSearching,
                matchingCrags,
                matchingClimbs,
                displayedInternational,
                displayedUsa,
                locationResultsCount,
                totalResultsCount,
                hasResults,
                selectCountry,
                onSearchInput,
                handleSearch,
                clearSearch,
                resetFilters
            };
        }
    });

    function mount() {
        const root = document.getElementById('location-directory-app');
        if (!root || root.__vue_app__) return;
        app.mount(root);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', mount);
    } else {
        mount();
    }
})();
