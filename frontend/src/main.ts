import { bootstrapApplication } from "@angular/platform-browser";
import { provideHttpClient, withInterceptors } from "@angular/common/http";
import { effect } from "@angular/core";
import { provideRouter } from "@angular/router";
import { AppComponent } from './app/components/app/app';
import { routes } from './app/routes';
import { I18nService } from './app/shared/i18n/i18n.service';
import { roomClosedInterceptor } from './app/shared/interceptors/room-closed.interceptor';
import { roomTokenInterceptor } from './app/shared/interceptors/room-token.interceptor';
import { useMediaChromeLanguage } from './app/shared/player/media-chrome';

bootstrapApplication(AppComponent, {
  providers: [
    provideRouter(routes),
    provideHttpClient(withInterceptors([roomTokenInterceptor, roomClosedInterceptor])),
  ],
})
  .then((app) => {
    // Commandes du lecteur (Media Chrome) dans la langue choisie, FR ou EN.
    const i18n = app.injector.get(I18nService);
    effect(() => useMediaChromeLanguage(i18n.language()), { injector: app.injector });
  })
  .catch(console.error);
