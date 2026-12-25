<script lang="ts">
	import AuthCallbackProjector from './auth-callback-projector.svelte';
	import PwaUpdatePrompt from './pwa-update-prompt.svelte';
</script>

<!-- What runs on every planner page: finishing a sign-in, and offering app updates. -->
<AuthCallbackProjector />
<PwaUpdatePrompt />
