import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Media } from '../../shared/models/media.model';
import { RoomSessionService } from '../../shared/services/room-session.service';
import { SYNC_SOCKET_FACTORY, SyncService } from '../../shared/services/sync.service';
import { FakeSyncSocket } from '../../shared/testing/fake-sync-socket';
import { MediaTreeComponent } from './media-tree';

const media = (id: string, overrides: Partial<Media> = {}): Media => ({
  id,
  source: 'upload',
  duration: 60,
  folder: null,
  owner: null,
  addedBy: { id: 'alex', name: 'Alex' },
  kind: 'video',
  title: id,
  originalName: id,
  mimeType: 'video/mp4',
  size: 1,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...overrides,
});

describe('MediaTreeComponent', () => {
  let fixture: ComponentFixture<MediaTreeComponent>;
  let http: HttpTestingController;
  let socket: FakeSyncSocket;

  const root = () => fixture.nativeElement as HTMLElement;
  const rows = () => Array.from(root().querySelectorAll('.row')).map((row) => row.querySelector('.label')?.textContent?.trim());
  /** Bouton par son texte (ou, pour une ligne de l'arborescence, par son nom). */
  const button = (label: string) =>
    Array.from(root().querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      (b.querySelector('.label') ?? b).textContent?.trim().startsWith(label),
    )!;

  const create = (items: Media[]) => {
    fixture = TestBed.createComponent(MediaTreeComponent);
    http.expectOne('/api/media/all').flush(items);
    fixture.detectChanges();
  };

  beforeEach(() => {
    socket = new FakeSyncSocket();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SYNC_SOCKET_FACTORY, useValue: () => socket },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(RoomSessionService).open({
      room: { code: 'K7P2QX', participants: [], expiresAt: '2026-12-02T10:00:00.000Z' },
      participant: { id: 'alex', name: 'Alex' },
      token: 'jeton',
    });
    TestBed.inject(SyncService).participants.set([
      { id: 'alex', name: 'Alex' },
      { id: 'sam', name: 'Sam' },
    ]);
  });

  afterEach(() => http.verify());

  it('affiche une branche par participant, avec ses dossiers et ses fichiers', () => {
    create([media('film'), media('ep1', { folder: 'Série', originalName: 'ep1.mkv', title: 'ep1.mkv' })]);

    expect(rows()).toEqual(['Alex vous', 'Série', 'ep1.mkv', 'film', 'Sam']);
    expect(root().textContent).toContain('en ligne');
    expect(root().textContent).toContain('Aucun fichier partagé.'); // Sam
  });

  it('un clic sur un fichier le lance pour tout le salon ; le fichier joué est mis en avant', () => {
    create([media('film')]);
    const chosen: Media[] = [];
    fixture.componentInstance.selected.subscribe((item) => chosen.push(item));
    fixture.componentRef.setInput('activeMediaId', 'film');
    fixture.detectChanges();

    root().querySelector<HTMLButtonElement>('.row.file')!.click();

    expect(chosen.map((item) => item.id)).toEqual(['film']);
    expect(root().querySelector('.row.file')!.classList.contains('active')).toBe(true);
  });

  it('partage direct d’un participant parti : grisé, impossible à lancer', () => {
    create([media('direct', { source: 'p2p', owner: { id: 'lou', name: 'Lou' }, addedBy: { id: 'lou', name: 'Lou' } })]);

    const file = root().querySelector<HTMLButtonElement>('.row.file')!;
    expect(file.disabled).toBe(true);
    expect(file.textContent).toContain('indisponible');
  });

  it('tout replier, déplier une branche, tout déplier', () => {
    create([media('ep1', { folder: 'Série', originalName: 'ep1.mkv', title: 'ep1.mkv' })]);

    button('Tout replier').click();
    fixture.detectChanges();
    expect(rows()).toEqual(['Alex vous', 'Sam']);

    button('Alex').click(); // la branche d'Alex seulement
    fixture.detectChanges();
    expect(rows()).toEqual(['Alex vous', 'Série', 'Sam']);

    button('Tout déplier').click();
    fixture.detectChanges();
    expect(rows()).toEqual(['Alex vous', 'Série', 'ep1.mkv', 'Sam']);
  });

  it('recherche : seuls les fichiers qui correspondent, branches dépliées', () => {
    create([media('film'), media('ep1', { folder: 'Série', originalName: 'ep1.mkv', title: 'ep1.mkv' })]);
    button('Tout replier').click();

    const search = root().querySelector<HTMLInputElement>('input.search')!;
    search.value = 'EP1';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(rows()).toEqual(['Alex vous', 'Série', 'ep1.mkv']);
    search.value = 'zzz';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(root().textContent).toContain('Aucun fichier ne correspond.');
  });

  it('un média ajouté ou supprimé dans le salon : l’arborescence se recharge', () => {
    create([]);
    expect(root().textContent).toContain('Aucun fichier partagé.');

    TestBed.inject(SyncService).connect('jeton');
    socket.receive('media:changed');
    http.expectOne('/api/media/all').flush([media('nouveau')]);
    fixture.detectChanges();

    expect(rows()).toContain('nouveau');
  });
});
