import { Routes } from '@angular/router';
import { AuthPageComponent } from './components/auth-page/auth-page';
import { HomePageComponent } from './components/home-page/home-page';
import { LibraryPageComponent } from './components/library-page/library-page';
import { ProfilePageComponent } from './components/profile-page/profile-page';
import { authGuard } from './shared/guards/auth.guard';
import { RoomPageComponent } from './components/room-page/room-page';
import { roomGuard } from './shared/guards/room.guard';

export const routes: Routes = [
  { path: '', pathMatch: 'full', component: HomePageComponent },
  { path: 'rooms/:code', component: RoomPageComponent, canActivate: [roomGuard] },
  // Comptes facultatifs : un seul composant, deux modes.
  { path: 'connexion', component: AuthPageComponent, data: { mode: 'login' } },
  { path: 'inscription', component: AuthPageComponent, data: { mode: 'register' } },
  { path: 'profil', component: ProfilePageComponent, canActivate: [authGuard] },
  { path: 'bibliotheque', component: LibraryPageComponent, canActivate: [authGuard] },
  { path: '**', redirectTo: '' },
];
