import { Routes } from '@angular/router';
import { AccountPageComponent } from './components/account-page/account-page';
import { HomePageComponent } from './components/home-page/home-page';
import { LibraryPageComponent } from './components/library-page/library-page';
import { ProfilePageComponent } from './components/profile-page/profile-page';
import { RoomPageComponent } from './components/room-page/room-page';
import { authGuard } from './shared/guards/auth.guard';
import { roomGuard } from './shared/guards/room.guard';

export const routes: Routes = [
  { path: '', pathMatch: 'full', component: HomePageComponent },
  { path: 'rooms/:code', component: RoomPageComponent, canActivate: [roomGuard] },
  // Comptes facultatifs : connexion / création (une page, deux modes), puis pages réservées aux comptes.
  { path: 'account', component: AccountPageComponent },
  { path: 'library', component: LibraryPageComponent, canActivate: [authGuard] },
  { path: 'profile', component: ProfilePageComponent, canActivate: [authGuard] },
  { path: '**', redirectTo: '' },
];
