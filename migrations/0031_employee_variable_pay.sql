-- Staff whose pay varies month to month (freelancers, hourly): the payroll
-- pages stop flagging their CTC against the last paid month.
ALTER TABLE employees ADD COLUMN variable_pay INTEGER NOT NULL DEFAULT 0;
