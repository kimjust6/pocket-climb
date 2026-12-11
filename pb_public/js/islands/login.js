(function () {
    function togglePasswordVisibility(inputId) {
        const input = document.getElementById(inputId);
        if (!input) return;
        input.type = input.type === 'password' ? 'text' : 'password';
    }

    function showOAuthError(msg) {
        const alertEl = document.getElementById('oauth-error-alert');
        const textEl = document.getElementById('oauth-error-text');
        if (alertEl && textEl) {
            textEl.textContent = msg;
            alertEl.classList.remove('hidden');
        }
    }

    async function startOAuthLogin(providerName) {
        try {
            const res = await fetch('/api/collections/users/auth-methods');
            if (!res.ok) {
                showOAuthError('Unable to fetch authentication methods.');
                return;
            }
            const methods = await res.json();
            const providers = (methods.oauth2 && methods.oauth2.providers) || methods.authProviders || [];
            const provider = providers.find((p) => p.name === providerName);
            if (!provider) {
                showOAuthError(`${providerName.charAt(0).toUpperCase() + providerName.slice(1)} OAuth2 is not enabled in PocketBase settings yet.`);
                return;
            }

            try {
                sessionStorage.setItem('pb_oauth_provider', JSON.stringify(provider));
                const redirectParam = new URLSearchParams(window.location.search).get('redirect');
                if (redirectParam) {
                    sessionStorage.setItem('pb_oauth_redirect', redirectParam);
                } else {
                    sessionStorage.removeItem('pb_oauth_redirect');
                }
            } catch (_) {}

            const redirectUrl = `${window.location.origin}/login`;
            window.location.href = provider.authUrl + encodeURIComponent(redirectUrl);
        } catch (err) {
            showOAuthError('Could not start OAuth sign-in. Please try again.');
        }
    }

    document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
        btn.addEventListener('click', () => {
            togglePasswordVisibility(btn.getAttribute('data-toggle-password'));
        });
    });

    document.querySelectorAll('[data-oauth-provider]').forEach((btn) => {
        btn.addEventListener('click', () => {
            startOAuthLogin(btn.getAttribute('data-oauth-provider'));
        });
    });

    // Complete OAuth2 redirect callback if `code` and `state` are present in query params
    (async function handleOAuthCallback() {
        const urlParams = new URLSearchParams(window.location.search);
        const code = urlParams.get('code');
        const state = urlParams.get('state');
        if (!code || !state) return;

        try {
            const rawProvider = sessionStorage.getItem('pb_oauth_provider');
            if (!rawProvider) return;
            const provider = JSON.parse(rawProvider);
            if (!provider || provider.state !== state) {
                showOAuthError('OAuth state mismatch. Please try signing in again.');
                return;
            }

            const redirectUrl = `${window.location.origin}/login`;
            const authRes = await fetch('/api/collections/users/auth-with-oauth2', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    provider: provider.name,
                    code,
                    codeVerifier: provider.codeVerifier,
                    redirectUrl
                })
            });

            if (!authRes.ok) {
                showOAuthError('Failed to exchange OAuth2 authorization code.');
                return;
            }

            const authData = await authRes.json();
            if (authData && authData.token) {
                sessionStorage.removeItem('pb_oauth_provider');
                const savedRedirect = sessionStorage.getItem('pb_oauth_redirect');
                sessionStorage.removeItem('pb_oauth_redirect');
                const tokenInput = document.getElementById('oauth-token-input');
                const form = document.getElementById('oauth-token-form');
                if (tokenInput && form) {
                    if (savedRedirect) {
                        const redirectInput = form.querySelector('input[name="redirect"]');
                        if (redirectInput) redirectInput.value = savedRedirect;
                    }
                    tokenInput.value = authData.token;
                    form.submit();
                }
            }
        } catch (_) {
            showOAuthError('An error occurred while completing OAuth2 sign-in.');
        }
    })();
})();

