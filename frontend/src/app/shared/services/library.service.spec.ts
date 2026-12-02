import { TestBed } from '@angular/core/testing';
import { HttpEventType, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { LibraryItem } from '../models/library.model';
import { LibraryService } from './library.service';

const ITEM: LibraryItem = {
  id: 'l1',
  source: 'upload',
  kind: 'audio',
  title: 'La chanson',
  originalName: 'chanson.mp3',
  folder: null,
  mimeType: 'audio/mpeg',
  size: 1234,
  duration: null,
  lastModified: null,
  createdAt: '2026-12-01T10:00:00.000Z',
};

describe('LibraryService', () => {
  let service: LibraryService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(LibraryService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('liste : page et taille ; recherche sans espaces autour, absente si vide', () => {
    service.list(2, 5, '  heat ').subscribe();
    const search = http.expectOne((request) => request.url === '/api/library');
    expect(search.request.params.get('page')).toBe('2');
    expect(search.request.params.get('limit')).toBe('5');
    expect(search.request.params.get('q')).toBe('heat');
    search.flush({ items: [], page: 2, limit: 5, total: 0, pages: 1, usedBytes: 0, quotaBytes: 1 });

    service.list(1, 10, '   ').subscribe();
    const all = http.expectOne((request) => request.url === '/api/library');
    expect(all.request.params.has('q')).toBe(false);
    all.flush({ items: [], page: 1, limit: 10, total: 0, pages: 1, usedBytes: 0, quotaBytes: 1 });
  });

  it('envoi : multipart (fichier et titre), avec la progression', () => {
    const types: HttpEventType[] = [];
    const file = new File(['ID3'], 'chanson.mp3', { type: 'audio/mpeg' });
    service.upload(file, 'La chanson').subscribe((event) => types.push(event.type));

    const request = http.expectOne({ method: 'POST', url: '/api/library' });
    const body = request.request.body as FormData;
    expect((body.get('file') as File).name).toBe('chanson.mp3');
    expect(body.get('title')).toBe('La chanson');
    expect(request.request.reportProgress).toBe(true);
    request.flush(ITEM);

    expect(types).toContain(HttpEventType.Response);
  });

  it('fichier local : seulement les métadonnées en JSON', () => {
    const declaration = {
      title: 'heat.mkv',
      duration: 10230,
      kind: 'video' as const,
      originalName: 'heat.mkv',
      mimeType: 'video/x-matroska',
      size: 2.1e9,
      lastModified: 1_700_000_000_000,
    };
    service.declareLocal(declaration).subscribe();

    const request = http.expectOne({ method: 'POST', url: '/api/library/local' });
    expect(request.request.body).toEqual(declaration);
    request.flush({ ...ITEM, source: 'local' });
  });

  it('liste filtrée : source=upload ou source=local, absente sinon', () => {
    service.list(1, 10, '', 'local').subscribe();
    const local = http.expectOne((request) => request.url === '/api/library');
    expect(local.request.params.get('source')).toBe('local');
    expect(local.request.params.has('q')).toBe(false);
    local.flush({ items: [], page: 1, limit: 10, total: 0, pages: 1, usedBytes: 0, quotaBytes: 1 });

    service.list().subscribe();
    const all = http.expectOne((request) => request.url === '/api/library');
    expect(all.request.params.has('source')).toBe(false);
    all.flush({ items: [], page: 1, limit: 10, total: 0, pages: 1, usedBytes: 0, quotaBytes: 1 });
  });

  it('renommer : PATCH du titre, renvoie l’élément', () => {
    let renamed: LibraryItem | undefined;
    service.rename('l1', 'Le tube').subscribe((item) => (renamed = item));
    const request = http.expectOne({ method: 'PATCH', url: '/api/library/l1' });
    expect(request.request.body).toEqual({ title: 'Le tube' });
    request.flush({ ...ITEM, title: 'Le tube' });
    expect(renamed?.title).toBe('Le tube');
  });

  it('suppression : DELETE avec un corps JSON (exigé par le serveur)', () => {
    service.remove('l1').subscribe();

    const request = http.expectOne({ method: 'DELETE', url: '/api/library/l1' });
    expect(request.request.body).toEqual({});
    request.flush(null, { status: 204, statusText: 'No Content' });
  });

  it('ajout au salon : POST, renvoie le média du salon', () => {
    let title = '';
    service.addToRoom('l1').subscribe((media) => (title = media.title));

    const request = http.expectOne({ method: 'POST', url: '/api/library/l1/add-to-room' });
    expect(request.request.body).toEqual({});
    request.flush({ id: 'm1', title: 'La chanson' });

    expect(title).toBe('La chanson');
  });
});
