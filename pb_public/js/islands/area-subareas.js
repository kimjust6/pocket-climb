(function () {
    if (typeof Vue === 'undefined') return;
    const { createApp, ref, computed, watch, onMounted } = Vue;

    const rootEl = document.getElementById('subareas-island');
    if (!rootEl || rootEl.__vue_app__) return;

    const dataEl = document.getElementById('subareas-island-data');
    let initialData = [];
    if (dataEl) {
        try {
            initialData = JSON.parse(dataEl.textContent || '[]');
        } catch (_) {}
    }

    const router = window.appRouter || (typeof VueRouter !== 'undefined' ? VueRouter.createRouter({
        history: VueRouter.createWebHistory(),
        routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }]
    }) : null);

    const app = createApp({
        setup() {
            const isMounted = ref(false);
            const allSubareas = ref(initialData);

            let route = null;
            let routerInstance = null;
            if (typeof VueRouter !== 'undefined') {
                try {
                    route = VueRouter.useRoute();
                    routerInstance = VueRouter.useRouter();
                } catch (_) {}
            }

            const initialType = (route && route.query && typeof route.query.sub_type === 'string')
                ? route.query.sub_type
                : 'ALL';
            const initialQuery = (route && route.query && typeof route.query.sub_q === 'string')
                ? route.query.sub_q
                : '';

            const searchQuery = ref(initialQuery);
            const typeFilter = ref(initialType);

            onMounted(() => {
                isMounted.value = true;
            });

            if (route) {
                watch(() => route.query.sub_q, (newQ) => {
                    if (typeof newQ === 'string' && newQ !== searchQuery.value) {
                        searchQuery.value = newQ;
                    }
                });
                watch(() => route.query.sub_type, (newT) => {
                    if (typeof newT === 'string' && newT !== typeFilter.value) {
                        typeFilter.value = newT;
                    }
                });
            }

            const boulderCount = computed(() => {
                return allSubareas.value.filter(s => Boolean(s.isBoulder)).length;
            });

            const cragCount = computed(() => {
                return allSubareas.value.length - boulderCount.value;
            });

            const filteredSubareas = computed(() => {
                const q = searchQuery.value.trim().toLowerCase();
                const tf = typeFilter.value;

                return allSubareas.value.filter(sub => {
                    if (tf === 'BOULDER' && !sub.isBoulder) return false;
                    if (tf === 'ROPE' && sub.isBoulder) return false;
                    if (q) {
                        const nameMatch = (sub.name || '').toLowerCase().includes(q);
                        const codeMatch = (sub.shortCode || '').toLowerCase().includes(q);
                        if (!nameMatch && !codeMatch) return false;
                    }
                    return true;
                });
            });

            function resetFilters() {
                searchQuery.value = '';
                typeFilter.value = 'ALL';
            }

            return {
                isMounted,
                allSubareas,
                searchQuery,
                typeFilter,
                boulderCount,
                cragCount,
                filteredSubareas,
                resetFilters
            };
        }
    });

    if (router) {
        try { app.use(router); } catch (_) {}
    }
    app.mount(rootEl);
})();
