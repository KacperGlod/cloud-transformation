import uuid

import pytest
from sqlalchemy import func, select

from backend.models import Cloud, CollectionCloud, ProcessingJob
from test_api import application, las_bytes, register, use_cookies


def upload(client, transport, *, collection_id=None, content=None):
    values = {"name": "Import do kolekcji"}
    if collection_id is not None:
        values["collectionId"] = collection_id
    content = las_bytes() if content is None else content
    if transport == "multipart":
        return client.post("/api/clouds", data=values, files={"file": ("sample.las", content)})
    return client.post("/api/conversions", params={"filename": "sample.las", **values}, content=content)


@pytest.mark.parametrize("transport", ["multipart", "raw"])
def test_import_can_assign_an_owned_collection_before_conversion(application, transport):
    app, client, settings = application
    register(client)
    collection = client.post("/api/collections", json={"name": "Pomiar"}).json()
    response = upload(client, transport, collection_id=collection["id"])
    assert response.status_code == 202, response.text
    job = response.json()
    assert job["status"] == "queued" and job["visibility"] == "private"
    assert client.get(f"/api/collections/{collection['id']}").json()["cloudIds"] == [job["cloudId"]]
    assert client.get(f"/api/clouds/{job['cloudId']}/info").json()["collections"] == [
        {"id": collection["id"], "name": "Pomiar"}]
    assert (settings.runtime_dir / job["id"] / "sample.las").read_bytes() == las_bytes()
    # Membership is durable and independent of a later conversion failure or collection removal.
    with app.state.database.session() as session:
        session.get(ProcessingJob, uuid.UUID(job["id"])).status = "failed"
        session.get(Cloud, uuid.UUID(job["cloudId"])).status = "failed"
        session.commit()
    assert client.get(f"/api/collections/{collection['id']}").json()["cloudIds"] == [job["cloudId"]]
    assert client.delete(f"/api/collections/{collection['id']}").status_code == 204
    assert client.get(f"/api/clouds/{job['cloudId']}").status_code == 200
    assert client.get(f"/api/jobs/{job['id']}").status_code == 200


@pytest.mark.parametrize("transport", ["multipart", "raw"])
def test_import_without_a_collection_stays_unassigned(application, transport):
    app, client, settings = application
    register(client)
    client.post("/api/collections", json={"name": "Nie wybieraj automatycznie"})
    response = upload(client, transport)
    assert response.status_code == 202, response.text
    with app.state.database.session() as session:
        assert session.scalar(select(func.count()).select_from(CollectionCloud)) == 0


@pytest.mark.parametrize("transport", ["multipart", "raw"])
@pytest.mark.parametrize("target, expected", [("foreign", 404), ("missing", 404), ("invalid", 422)])
def test_unavailable_collection_rejects_import_before_creating_records(application, transport, target, expected):
    app, client, settings = application
    _, owner_cookies = register(client)
    register(client, "other-collection@example.test")
    foreign = client.post("/api/collections", json={"name": "Obca kolekcja"}).json()
    use_cookies(client, owner_cookies)
    collection_id = {"foreign": foreign["id"], "missing": str(uuid.uuid4()), "invalid": "invalid"}[target]
    response = upload(client, transport, collection_id=collection_id)
    assert response.status_code == expected, response.text
    assert client.get("/api/clouds").json() == {"clouds": []}
    assert client.get("/api/jobs").json() == {"jobs": []}
    assert list(settings.runtime_dir.iterdir()) == []
    with app.state.database.session() as session:
        assert session.scalar(select(func.count()).select_from(CollectionCloud)) == 0


def test_cloud_job_and_membership_are_created_atomically(application, monkeypatch):
    app, client, settings = application
    register(client)
    collection = client.post("/api/collections", json={"name": "Pomiar"}).json()

    def fail_membership(*_args):
        raise RuntimeError("Cannot assign collection")

    monkeypatch.setattr("backend.services.add_collection_clouds", fail_membership)
    with pytest.raises(RuntimeError, match="Cannot assign collection"):
        upload(client, "raw", collection_id=collection["id"])
    with app.state.database.session() as session:
        for model in (Cloud, ProcessingJob, CollectionCloud):
            assert session.scalar(select(func.count()).select_from(model)) == 0
    assert list(settings.runtime_dir.iterdir()) == []
