"""Optional Redis broker. Task messages contain a room ID only."""
import os
from celery import Celery
from celery.signals import worker_process_init,worker_process_shutdown
from . import database
from .insights import analyze

queue=Celery("cuepoint",broker=os.getenv("REDIS_URL","redis://localhost:6379/0"))
queue.conf.update(task_ignore_result=True,task_acks_late=True,worker_prefetch_multiplier=1,
                  broker_connection_retry_on_startup=True,broker_connection_timeout=2,
                  broker_transport_options={"socket_connect_timeout":2,"socket_timeout":2})
@worker_process_init.connect
def init_worker(**kwargs):database.initialize()
@worker_process_shutdown.connect
def close_worker(**kwargs):database.close()

@queue.task(name="cuepoint.meeting_insights",autoretry_for=(OSError,),retry_backoff=True,max_retries=3)
def refresh_insights(rid):analyze(rid)

