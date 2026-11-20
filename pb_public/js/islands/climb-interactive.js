(function () {
    if (typeof Vue === 'undefined') return;
    const { createApp, ref, computed, onMounted } = Vue;

    const rootEl = document.getElementById('climb-interactive-island');
    if (!rootEl || rootEl.__vue_app__) return;

    const dataEl = document.getElementById('climb-island-data');
    let initialClimb = {};
    if (dataEl) {
        try { initialClimb = JSON.parse(dataEl.textContent || '{}'); } catch (_) {}
    }

    const router = window.appRouter || (typeof VueRouter !== 'undefined' ? VueRouter.createRouter({
        history: VueRouter.createWebHistory(),
        routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }]
    }) : null);

    const app = createApp({
        setup() {
            const isMounted = ref(false);
            const climb = ref(initialClimb);
            const showGradeModal = ref(false);
            const unitMode = ref('metric'); // 'metric' (m) or 'imperial' (ft)
            const isBookmarked = ref(false);
            const copied = ref(false);

            onMounted(() => {
                isMounted.value = true;
                if (window.location.hash === '#grade-converter') {
                    showGradeModal.value = true;
                }
                try {
                    const savedUnits = localStorage.getItem('wiki_bloc_units');
                    if (savedUnits === 'imperial' || savedUnits === 'metric') {
                        unitMode.value = savedUnits;
                    }
                    const savedClimbs = JSON.parse(localStorage.getItem('wiki_bloc_saved_climbs') || '[]');
                    isBookmarked.value = savedClimbs.some(c => c.id === climb.value.id);
                } catch (_) {}
            });

            function toggleUnits() {
                unitMode.value = unitMode.value === 'metric' ? 'imperial' : 'metric';
                try {
                    localStorage.setItem('wiki_bloc_units', unitMode.value);
                } catch (_) {}
            }

            const formattedLength = computed(() => {
                const len = climb.value.length || 0;
                if (len <= 0) return '';
                if (unitMode.value === 'imperial') {
                    const feet = Math.round(len * 3.28084);
                    return feet + ' ft';
                }
                return len + ' m';
            });

            const difficultyPercent = computed(() => {
                const rank = climb.value.difficultyRank || 20;
                return Math.min(100, Math.max(10, Math.round((rank / 80) * 100)));
            });

            const tierColor = computed(() => {
                const t = climb.value.difficultyTier;
                if (t === 'Beginner') return '#10b981'; // emerald
                if (t === 'Intermediate') return '#3b82f6'; // blue
                if (t === 'Advanced') return '#f59e0b'; // amber
                if (t === 'Expert') return '#ef4444'; // red
                if (t === 'Elite') return '#8b5cf6'; // purple
                return '#6b7280';
            });

            const tierBadgeClass = computed(() => {
                const t = climb.value.difficultyTier;
                if (t === 'Beginner') return 'badge-success';
                if (t === 'Intermediate') return 'badge-info';
                if (t === 'Advanced') return 'badge-warning';
                if (t === 'Expert') return 'badge-error';
                if (t === 'Elite') return 'badge-secondary';
                return 'badge-ghost';
            });

            const tierTextColor = computed(() => {
                const t = climb.value.difficultyTier;
                if (t === 'Beginner') return 'text-success';
                if (t === 'Intermediate') return 'text-info';
                if (t === 'Advanced') return 'text-warning';
                if (t === 'Expert') return 'text-error';
                if (t === 'Elite') return 'text-secondary';
                return 'text-base-content';
            });

            function toggleBookmark() {
                try {
                    let list = JSON.parse(localStorage.getItem('wiki_bloc_saved_climbs') || '[]');
                    const idx = list.findIndex(c => c.id === climb.value.id);
                    if (idx >= 0) {
                        list.splice(idx, 1);
                        isBookmarked.value = false;
                    } else {
                        list.push({
                            id: climb.value.id,
                            name: climb.value.name,
                            url: climb.value.url,
                            primaryGrade: climb.value.primaryGrade,
                            savedAt: new Date().toISOString()
                        });
                        isBookmarked.value = true;
                    }
                    localStorage.setItem('wiki_bloc_saved_climbs', JSON.stringify(list));
                } catch (_) {
                    isBookmarked.value = !isBookmarked.value;
                }
            }

            function handleCopyLink() {
                try {
                    navigator.clipboard.writeText(window.location.href);
                    copied.value = true;
                    setTimeout(() => { copied.value = false; }, 2000);
                } catch (_) {
                    copied.value = true;
                    setTimeout(() => { copied.value = false; }, 2000);
                }
            }

            function handleShare() {
                if (navigator.share) {
                    navigator.share({
                        title: climb.value.name + ' - Climbing Beta',
                        text: 'Check out ' + climb.value.name + ' (' + (climb.value.primaryGrade || '') + ') on Wiki Bloc',
                        url: window.location.href
                    }).catch(() => {});
                } else {
                    handleCopyLink();
                }
            }

            return {
                isMounted,
                climb,
                showGradeModal,
                unitMode,
                toggleUnits,
                formattedLength,
                difficultyPercent,
                tierColor,
                tierBadgeClass,
                tierTextColor,
                isBookmarked,
                copied,
                toggleBookmark,
                handleCopyLink,
                handleShare
            };
        }
    });

    if (router) {
        try { app.use(router); } catch (_) {}
    }
    app.mount(rootEl);
})();
