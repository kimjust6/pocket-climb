(function () {
    if (typeof Vue === 'undefined') return;
    const { createApp, ref, computed, watch, onMounted } = Vue;

    const rootEl = document.getElementById('area-climbs-island');
    if (!rootEl || rootEl.__vue_app__) return;

    const climbsDataEl = document.getElementById('area-climbs-island-data');
    const authDataEl = document.getElementById('area-climbs-auth-data');

    let initialClimbs = [];
    let initialAuth = { isAuthenticated: false, canonicalPath: '/' };

    if (climbsDataEl) {
        try { initialClimbs = JSON.parse(climbsDataEl.textContent || '[]'); } catch (_) {}
    }
    if (authDataEl) {
        try { initialAuth = JSON.parse(authDataEl.textContent || '{}'); } catch (_) {}
    }

    const router = window.appRouter || (typeof VueRouter !== 'undefined' ? VueRouter.createRouter({
        history: VueRouter.createWebHistory(),
        routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }]
    }) : null);

    const app = createApp({
        setup() {
            const isMounted = ref(false);
            const allClimbs = ref(initialClimbs);
            const auth = ref(initialAuth);

            let route = null;
            let routerInstance = null;
            if (typeof VueRouter !== 'undefined') {
                try {
                    route = VueRouter.useRoute();
                    routerInstance = VueRouter.useRouter();
                } catch (_) {}
            }

            const initialQ = (route && route.query && typeof route.query.climb_q === 'string')
                ? route.query.climb_q
                : '';
            const initialDisc = (route && route.query && typeof route.query.disc === 'string')
                ? route.query.disc
                : 'ALL';
            const initialMinGrade = (route && route.query && typeof route.query.min_grade === 'string')
                ? route.query.min_grade
                : '';
            const initialMaxGrade = (route && route.query && typeof route.query.max_grade === 'string')
                ? route.query.max_grade
                : '';
            const initialSort = (route && route.query && typeof route.query.sort === 'string')
                ? route.query.sort
                : 'default';

            const searchQuery = ref(initialQ);
            const disciplineFilter = ref(initialDisc);
            const minGradeRank = ref(initialMinGrade);
            const maxGradeRank = ref(initialMaxGrade);
            const sortBy = ref(initialSort);
            const viewMode = ref('grid');

            onMounted(() => {
                isMounted.value = true;
                try {
                    const savedView = localStorage.getItem('wiki_bloc_view_mode');
                    if (savedView === 'grid' || savedView === 'compact') {
                        viewMode.value = savedView;
                    }
                } catch (_) {}
            });

            let isSyncingFromRoute = false;

            if (route) {
                watch(() => route.query.climb_q, (newQ) => {
                    const val = typeof newQ === 'string' ? newQ : '';
                    if (val !== searchQuery.value) {
                        isSyncingFromRoute = true;
                        searchQuery.value = val;
                        isSyncingFromRoute = false;
                    }
                });
                watch(() => route.query.disc, (newD) => {
                    const val = typeof newD === 'string' ? newD : 'ALL';
                    if (val !== disciplineFilter.value) {
                        isSyncingFromRoute = true;
                        disciplineFilter.value = val;
                        isSyncingFromRoute = false;
                    }
                });
                watch(() => route.query.min_grade, (newMin) => {
                    const val = typeof newMin === 'string' ? newMin : '';
                    if (val !== minGradeRank.value) {
                        isSyncingFromRoute = true;
                        minGradeRank.value = val;
                        isSyncingFromRoute = false;
                    }
                });
                watch(() => route.query.max_grade, (newMax) => {
                    const val = typeof newMax === 'string' ? newMax : '';
                    if (val !== maxGradeRank.value) {
                        isSyncingFromRoute = true;
                        maxGradeRank.value = val;
                        isSyncingFromRoute = false;
                    }
                });
                watch(() => route.query.sort, (newS) => {
                    const val = typeof newS === 'string' ? newS : 'default';
                    if (val !== sortBy.value) {
                        isSyncingFromRoute = true;
                        sortBy.value = val;
                        isSyncingFromRoute = false;
                    }
                });
            }

            // Sync filter & sort state back to the URL query string
            watch([searchQuery, disciplineFilter, minGradeRank, maxGradeRank, sortBy], ([q, disc, minG, maxG, sort]) => {
                if (isSyncingFromRoute || !isMounted.value) return;

                const currentQuery = (route && route.query) ? { ...route.query } : {};
                const syncParam = (key, val, defaultVal) => {
                    if (val !== undefined && val !== null && val !== '' && val !== defaultVal) {
                        currentQuery[key] = String(val);
                    } else {
                        delete currentQuery[key];
                    }
                };

                syncParam('climb_q', q.trim(), '');
                syncParam('disc', disc, 'ALL');
                syncParam('min_grade', minG, '');
                syncParam('max_grade', maxG, '');
                syncParam('sort', sort, 'default');

                if (routerInstance && typeof routerInstance.replace === 'function') {
                    routerInstance.replace({ query: currentQuery, hash: window.location.hash || undefined }).catch(() => {});
                } else if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
                    const params = new URLSearchParams();
                    Object.keys(currentQuery).forEach((k) => {
                        if (currentQuery[k] !== undefined) params.set(k, String(currentQuery[k]));
                    });
                    const qs = params.toString();
                    const nextUrl = window.location.pathname + (qs ? '?' + qs : '') + (window.location.hash || '');
                    window.history.replaceState(window.history.state, '', nextUrl);
                }
            });

            // Extract unique disciplines with route counts
            const availableDisciplines = computed(() => {
                const map = {};
                allClimbs.value.forEach(cl => {
                    (cl.disciplines || []).forEach(d => {
                        const k = d.toLowerCase();
                        map[k] = (map[k] || 0) + 1;
                    });
                });
                return Object.keys(map).map(k => ({
                    name: k,
                    label: k,
                    count: map[k]
                })).sort((a, b) => b.count - a.count);
            });

            // Keep min <= max when both are selected
            watch(minGradeRank, (newMin) => {
                if (newMin !== '' && maxGradeRank.value !== '' && Number(newMin) > Number(maxGradeRank.value)) {
                    maxGradeRank.value = newMin;
                }
            });
            watch(maxGradeRank, (newMax) => {
                if (newMax !== '' && minGradeRank.value !== '' && Number(newMax) < Number(minGradeRank.value)) {
                    minGradeRank.value = newMax;
                }
            });

            // Extract unique grades present in this area, ordered from easiest to hardest
            const availableGradeOptions = computed(() => {
                const byRank = new Map();
                allClimbs.value.forEach(cl => {
                    const rank = Number(cl.difficultyRank || 0);
                    const grade = String(cl.primaryGrade || '').trim();
                    if (rank > 0 && grade) {
                        if (!byRank.has(rank)) {
                            byRank.set(rank, { rank, labels: new Set([grade]) });
                        } else {
                            byRank.get(rank).labels.add(grade);
                        }
                    }
                });
                return Array.from(byRank.values())
                    .sort((a, b) => a.rank - b.rank)
                    .map(entry => ({
                        rank: entry.rank,
                        label: Array.from(entry.labels).slice(0, 2).join(' / ')
                    }));
            });

            const hasActiveFilters = computed(() => {
                return searchQuery.value.trim() !== '' ||
                    disciplineFilter.value !== 'ALL' ||
                    minGradeRank.value !== '' ||
                    maxGradeRank.value !== '' ||
                    sortBy.value !== 'default';
            });

            function resetAllFilters() {
                searchQuery.value = '';
                disciplineFilter.value = 'ALL';
                minGradeRank.value = '';
                maxGradeRank.value = '';
                sortBy.value = 'default';
            }

            const filteredClimbs = computed(() => {
                const q = searchQuery.value.trim().toLowerCase();
                const disc = disciplineFilter.value.toLowerCase();
                const minRank = minGradeRank.value !== '' ? Number(minGradeRank.value) : null;
                const maxRank = maxGradeRank.value !== '' ? Number(maxGradeRank.value) : null;
                const sort = sortBy.value;

                let list = allClimbs.value.filter(cl => {
                    // Discipline filter
                    if (disc !== 'all') {
                        const clDiscs = (cl.disciplines || []).map(d => d.toLowerCase());
                        if (!clDiscs.includes(disc)) return false;
                    }

                    // Min/Max Grade Range filter
                    if (minRank !== null || maxRank !== null) {
                        const rank = Number(cl.difficultyRank || 0);
                        if (rank <= 0) return false;
                        if (minRank !== null && rank < minRank) return false;
                        if (maxRank !== null && rank > maxRank) return false;
                    }

                    // Search query
                    if (q) {
                        const nameMatch = (cl.name || '').toLowerCase().includes(q);
                        const faMatch = (cl.fa || '').toLowerCase().includes(q);
                        const subMatch = (cl.subAreaName || '').toLowerCase().includes(q);
                        const gradeMatch = (cl.primaryGrade || '').toLowerCase().includes(q);
                        const descMatch = (cl.description || '').toLowerCase().includes(q);
                        if (!nameMatch && !faMatch && !subMatch && !gradeMatch && !descMatch) {
                            return false;
                        }
                    }

                    return true;
                });

                // Sorting
                const getFirstDiscipline = (cl) => ((cl.disciplines && cl.disciplines[0]) || '').toLowerCase();
                const sortComparators = {
                    'name-asc': (a, b) => (a.name || '').localeCompare(b.name || ''),
                    'name-desc': (a, b) => (b.name || '').localeCompare(a.name || ''),
                    'grade-asc': (a, b) => (a.difficultyRank || 0) - (b.difficultyRank || 0),
                    'grade-desc': (a, b) => (b.difficultyRank || 0) - (a.difficultyRank || 0),
                    'discipline-asc': (a, b) => getFirstDiscipline(a).localeCompare(getFirstDiscipline(b)),
                    'discipline-desc': (a, b) => getFirstDiscipline(b).localeCompare(getFirstDiscipline(a)),
                    'length-desc': (a, b) => (b.length || 0) - (a.length || 0),
                    'length-asc': (a, b) => (a.length || 0) - (b.length || 0),
                    'pitches-desc': (a, b) => (b.pitchesCount || 0) - (a.pitchesCount || 0),
                    'pitches-asc': (a, b) => (a.pitchesCount || 0) - (b.pitchesCount || 0),
                };
                if (sortComparators[sort]) {
                    list.sort(sortComparators[sort]);
                }

                return list;
            });

            function toggleColumnSort(column, initialDir = 'asc') {
                const ascKey = `${column}-asc`;
                const descKey = `${column}-desc`;
                if (sortBy.value === ascKey) {
                    sortBy.value = descKey;
                } else if (sortBy.value === descKey) {
                    sortBy.value = ascKey;
                } else {
                    sortBy.value = initialDir === 'desc' ? descKey : ascKey;
                }
            }

            function getSortArrow(column) {
                if (sortBy.value === `${column}-asc`) return '↑';
                if (sortBy.value === `${column}-desc`) return '↓';
                return '↕';
            }

            function getAriaSort(column) {
                if (sortBy.value === `${column}-asc`) return 'ascending';
                if (sortBy.value === `${column}-desc`) return 'descending';
                return 'none';
            }

            function handleImageError(event, fallbackUrl) {
                if (fallbackUrl && event && event.target && event.target.src !== fallbackUrl) {
                    event.target.src = fallbackUrl;
                }
            }

            return {
                isMounted,
                allClimbs,
                auth,
                searchQuery,
                disciplineFilter,
                minGradeRank,
                maxGradeRank,
                sortBy,
                viewMode,
                availableDisciplines,
                availableGradeOptions,
                hasActiveFilters,
                filteredClimbs,
                resetAllFilters,
                toggleColumnSort,
                getSortArrow,
                getAriaSort,
                handleImageError
            };
        }
    });

    if (router) {
        try { app.use(router); } catch (_) {}
    }
    app.mount(rootEl);
})();
