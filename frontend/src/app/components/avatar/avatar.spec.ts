import { TestBed } from '@angular/core/testing';
import { AvatarColor } from '../../shared/models/user.model';
import { AvatarComponent } from './avatar';

describe('AvatarComponent', () => {
  const render = (name: string, color?: AvatarColor) => {
    const fixture = TestBed.createComponent(AvatarComponent);
    fixture.componentRef.setInput('name', name);
    if (color) fixture.componentRef.setInput('color', color);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('.avatar')!;
  };

  it('affiche l’initiale en majuscule, sur la couleur choisie', () => {
    const avatar = render('reese', 'blue');

    expect(avatar.textContent).toBe('R');
    expect(avatar.getAttribute('data-color')).toBe('blue');
  });

  it('couleur par défaut : teal', () => {
    expect(render('Alex').getAttribute('data-color')).toBe('teal');
  });

  it('lettre accentuée, emoji, espaces, nom vide', () => {
    expect(render('éloïse').textContent).toBe('É');
    expect(render('🎬 Cinéphile').textContent).toBe('🎬');
    expect(render('  sam').textContent).toBe('S');
    expect(render('').textContent).toBe('?');
  });

  it('décoratif : caché aux lecteurs d’écran (le nom est écrit à côté)', () => {
    expect(render('Reese').getAttribute('aria-hidden')).toBe('true');
  });
});
