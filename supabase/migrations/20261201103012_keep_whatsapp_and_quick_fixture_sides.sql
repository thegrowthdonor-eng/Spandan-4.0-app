alter table public.fixtures drop constraint fixture_referenced_sides,
add constraint fixture_referenced_sides check (
  (manual_request_id is not null and num_nonnulls(participant_a_application_id,participant_b_application_id,participant_a_group_id,participant_b_group_id,participant_a_manual_id,participant_b_manual_id)=0)
  or (manual_request_id is null
    and num_nonnulls(participant_a_application_id,participant_a_group_id,participant_a_manual_id)=1
    and num_nonnulls(participant_b_application_id,participant_b_group_id,participant_b_manual_id)=1
    and (participant_a_application_id is null)=(participant_b_application_id is null)
    and (participant_a_group_id is null)=(participant_b_group_id is null)
    and coalesce(participant_a_application_id,participant_a_group_id,participant_a_manual_id)
      <>coalesce(participant_b_application_id,participant_b_group_id,participant_b_manual_id)));
